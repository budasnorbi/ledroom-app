#include <uv.h>
#include <node.h>
#include <windows.h>
#include <TlHelp32.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <string>
#include <mutex>
#include <thread>
#include <vector>
#include <cstring>

using namespace v8;

// --- Rekordbox memory reading ---

DWORD GetProcId(const wchar_t *procName)
{
    DWORD procId = 0;
    HANDLE hSnap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (hSnap != INVALID_HANDLE_VALUE)
    {
        PROCESSENTRY32W procEntry;
        procEntry.dwSize = sizeof(procEntry);
        if (Process32FirstW(hSnap, &procEntry))
        {
            do
            {
                if (!_wcsicmp(procEntry.szExeFile, procName))
                {
                    procId = procEntry.th32ProcessID;
                    break;
                }
            } while (Process32NextW(hSnap, &procEntry));
        }
        CloseHandle(hSnap);
    }
    return procId;
}

uintptr_t GetModuleBaseAddress(DWORD procId, const wchar_t *modName)
{
    uintptr_t modBaseAddr = 0;
    HANDLE hSnap = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, procId);
    if (hSnap != INVALID_HANDLE_VALUE)
    {
        MODULEENTRY32W modEntry;
        modEntry.dwSize = sizeof(modEntry);
        if (Module32FirstW(hSnap, &modEntry))
        {
            do
            {
                if (!_wcsicmp(modEntry.szModule, modName))
                {
                    modBaseAddr = (uintptr_t)modEntry.modBaseAddr;
                    break;
                }
            } while (Module32NextW(hSnap, &modEntry));
        }
        CloseHandle(hSnap);
    }
    return modBaseAddr;
}

uintptr_t FindDMAAddy(HANDLE hProc, uintptr_t ptr, std::vector<unsigned int> offsets)
{
    uintptr_t addr = ptr;
    for (unsigned int i = 0; i < offsets.size(); ++i)
    {
        ReadProcessMemory(hProc, (BYTE *)addr, &addr, sizeof(addr), 0);
        addr += offsets[i];
    }
    return addr;
}

// How a value is stored in rekordbox's memory.
enum class Type
{
    F32,
    F64,
    U8,
    U32,
};

// Where a value is found.
enum class Source
{
    Chain, // pointer chain from the rekordbox.exe base (FindDMAAddy style)
    Eq,    // field of a deck's EQ object, located by vtable (see LocateEqObjects)
    None,  // not known for this version: read as NaN
};

// One value to read. Chain: static offset from the rekordbox.exe base, then the
// offsets to follow. Eq: offsets = {deck index, field offset in the EQ object}.
struct Chain
{
    Type type;
    uintptr_t baseOffset;
    std::vector<unsigned int> offsets;
    Source source = Source::Chain;
};

// Values per deck, in this order (the order of the array passed to JS):
// fader, time, tempo, playing, song id, low, mid, high.
static const size_t VALUES_PER_DECK = 8;
static const size_t DECKS = 2;

// Offsets of one rekordbox version: DECKS * VALUES_PER_DECK values.
struct Profile
{
    const wchar_t *version; // version prefix of rekordbox.exe, e.g. L"6.6.8"
    std::vector<Chain> chains;
    uintptr_t eqVtableRva = 0;      // EQ objects: vtable RVA (0 = EQ read by chains)
    unsigned int eqIndexOffset = 0; // EQ objects: channel index field (0-based)
};

// rekordbox 7.2.14 (found by live analysis, re-checked after a restart):
// everything hangs off one global object R = [exe+0x5c9dcc0].
//   R+0x98 -> audio graph; graph+0x420 = juce::Array of deck players (streaming
//   event senders wrapping the IPlayer at +0x40); IPlayer+0x158 -> playback
//   object (time +0x138, BPM +0x1a0, audio running +0x190); IPlayer+0xf8 -> +0x20 ->
//   +0x90 -> song id (djmdContent.ID) at +0x18.
//   R+0x90 -> +0x1b0 -> channel array (8 bytes per channel from +0x28) -> fader at +0x38.
//   EQ: one object per channel (vtable RVA 0x376b650), channel index at +0x68,
//   HIGH/MID/LOW at +0x70/+0x78/+0x80, all 0..1 with 0.5 = center.
static std::vector<Chain> Rekordbox7214Deck(unsigned int deck)
{
    const uintptr_t R = 0x5C9DCC0;
    const unsigned int player = 8 * deck;
    return {
        {Type::F64, R, {0x90, 0x1B0, 0x28 + 8 * deck, 0x38}},                // CHANNEL FADER
        {Type::F64, R, {0x98, 0x420, player, 0x40, 0x158, 0x138}},           // TIME (s)
        {Type::F32, R, {0x98, 0x420, player, 0x40, 0x158, 0x1A0}},           // TEMPO (current BPM)
        // IS PLAYING: audio running (+0x190). +0x160 is the play button state, which
        // stays on when the track has played to its end.
        {Type::U8, R, {0x98, 0x420, player, 0x40, 0x158, 0x190}},
        {Type::U32, R, {0x98, 0x420, player, 0x40, 0xF8, 0x20, 0x90, 0x18}}, // SONG ID
        {Type::F64, 0, {deck, 0x80}, Source::Eq},                            // LOW KNOB
        {Type::F64, 0, {deck, 0x78}, Source::Eq},                            // MID KNOB
        {Type::F64, 0, {deck, 0x70}, Source::Eq},                            // HIGH KNOB
    };
}

static std::vector<Profile> MakeProfiles()
{
    Profile v7{L"7.2.14", {}, 0x376B650, 0x68};
    for (unsigned int deck = 0; deck < DECKS; deck++)
    {
        const auto d = Rekordbox7214Deck(deck);
        v7.chains.insert(v7.chains.end(), d.begin(), d.end());
    }
    Profile v6{L"6.6.8",
               {
                   // DECK 1
                   {Type::F32, 0x03F7BCD8, {0xF0, 0x408, 0x0, 0x238, 0x0, 0x410, 0x30, 0xC}},  // CHANNEL FADER
                   {Type::F64, 0x03FCB738, {0x0, 0x1F8, 0x128, 0x108, 0x138}},                  // TIME
                   {Type::F32, 0x03FBF5E0, {0x160, 0x130, 0x18, 0x18C}},                        // TEMPO
                   {Type::U8, 0x03FCB738, {0x0, 0x230, 0x188}},                                 // IS PLAYING
                   {Type::U32, 0x03FACE70, {0x8, 0x98, 0x0, 0x120}},                            // SONG ID
                   {Type::F64, 0x03FBF5E0, {0xD0, 0x40, 0x20, 0x260}},                          // LOW KNOB
                   {Type::F64, 0x03FBF5E0, {0xD0, 0x40, 0x20, 0x258}},                          // MID KNOB
                   {Type::F64, 0x03FBF5E0, {0xD0, 0x40, 0x20, 0x250}},                          // HIGH KNOB
                   // DECK 2
                   {Type::F32, 0x03FC0220, {0x8, 0x180, 0x28, 0x150, 0x8, 0x410, 0x30, 0x10}}, // CHANNEL FADER
                   {Type::F64, 0x03FCB738, {0x8, 0x230, 0x138}},                                // TIME
                   {Type::F32, 0x03FC04F0, {0x0, 0x58, 0x8, 0x58, 0x24}},                       // TEMPO
                   {Type::U8, 0x03FCB738, {0x8, 0x218, 0x50, 0x108, 0x188}},                    // IS PLAYING
                   {Type::U32, 0x03F626C8, {0x58, 0x50, 0xB0}},                                 // SONG ID
                   {Type::F64, 0x03FBF5E0, {0xD8, 0x40, 0x20, 0x260}},                          // LOW KNOB
                   {Type::F64, 0x03FBF5E0, {0xD8, 0x40, 0x20, 0x258}},                          // MID KNOB
                   {Type::F64, 0x03FBF5E0, {0xD8, 0x40, 0x20, 0x250}},                          // HIGH KNOB
               }};
    return {v6, v7};
}

static const std::vector<Profile> PROFILES = MakeProfiles();

// How often the pointer chains are followed again: rekordbox moves some of its
// objects (e.g. when a track is loaded), which leaves resolved addresses stale.
static const auto RESOLVE_INTERVAL = std::chrono::milliseconds(250);
// Least time between two searches for the EQ objects (a search reads all of
// rekordbox's heap, about a second).
static const auto EQ_SEARCH_INTERVAL = std::chrono::seconds(5);

struct Packet
{
    Type type;
    uintptr_t addr; // 0 = not available
};

struct ReaderState
{
    HANDLE hProcess = nullptr;
    uintptr_t base = 0;
    const Profile *profile = nullptr;
    std::vector<Packet> packets;
    std::chrono::steady_clock::time_point resolvedAt;
    uintptr_t eqObjects[DECKS] = {};
    std::chrono::steady_clock::time_point eqSearchedAt;
    bool initialized = false;
};

// File version of the running rekordbox.exe, e.g. L"7.2.14.323".
static std::wstring ProcessVersion(HANDLE hProc)
{
    wchar_t path[MAX_PATH];
    DWORD len = MAX_PATH;
    if (!QueryFullProcessImageNameW(hProc, 0, path, &len)) return L"";
    DWORD handle = 0;
    const DWORD size = GetFileVersionInfoSizeW(path, &handle);
    if (!size) return L"";
    std::vector<unsigned char> info(size);
    if (!GetFileVersionInfoW(path, 0, size, info.data())) return L"";
    VS_FIXEDFILEINFO *fixed = nullptr;
    UINT fixedLen = 0;
    if (!VerQueryValueW(info.data(), L"\\", reinterpret_cast<void **>(&fixed), &fixedLen) || !fixed) return L"";
    return std::to_wstring(HIWORD(fixed->dwFileVersionMS)) + L"." + std::to_wstring(LOWORD(fixed->dwFileVersionMS)) + L"." +
           std::to_wstring(HIWORD(fixed->dwFileVersionLS)) + L"." + std::to_wstring(LOWORD(fixed->dwFileVersionLS));
}

// Offsets for this rekordbox version (matched by "major.minor.patch."), or null.
static const Profile *FindProfile(const std::wstring &version)
{
    for (const Profile &p : PROFILES)
    {
        const std::wstring prefix = std::wstring(p.version) + L".";
        if (version.rfind(prefix, 0) == 0) return &p;
    }
    return nullptr;
}

// True while every known EQ object still carries its vtable (not freed / reused).
static bool EqObjectsValid(const ReaderState &state)
{
    const uintptr_t vtable = state.base + state.profile->eqVtableRva;
    for (uintptr_t obj : state.eqObjects)
    {
        uintptr_t v = 0;
        if (!obj || !ReadProcessMemory(state.hProcess, (LPCVOID)obj, &v, sizeof(v), nullptr) || v != vtable)
            return false;
    }
    return true;
}

// Find the EQ object of each deck: scan rekordbox's private read/write memory for
// objects starting with the EQ vtable, and map them to decks by their channel index.
static void LocateEqObjects(ReaderState &state)
{
    state.eqSearchedAt = std::chrono::steady_clock::now();
    for (uintptr_t &obj : state.eqObjects) obj = 0;
    const uintptr_t vtable = state.base + state.profile->eqVtableRva;
    const size_t CHUNK = 16u << 20;
    std::vector<uintptr_t> buffer(CHUNK / sizeof(uintptr_t));
    MEMORY_BASIC_INFORMATION mbi;
    for (uintptr_t addr = 0; VirtualQueryEx(state.hProcess, (LPCVOID)addr, &mbi, sizeof(mbi)) == sizeof(mbi);
         addr = (uintptr_t)mbi.BaseAddress + mbi.RegionSize)
    {
        if (mbi.State != MEM_COMMIT || mbi.Type != MEM_PRIVATE || mbi.Protect != PAGE_READWRITE) continue;
        const uintptr_t regionEnd = (uintptr_t)mbi.BaseAddress + mbi.RegionSize;
        for (uintptr_t at = (uintptr_t)mbi.BaseAddress; at < regionEnd; at += CHUNK)
        {
            const size_t bytes = std::min<size_t>(CHUNK, regionEnd - at);
            SIZE_T got = 0;
            if (!ReadProcessMemory(state.hProcess, (LPCVOID)at, buffer.data(), bytes, &got)) continue;
            for (size_t i = 0; i < got / sizeof(uintptr_t); i++)
            {
                if (buffer[i] != vtable) continue;
                const uintptr_t obj = at + i * sizeof(uintptr_t);
                uint32_t index = 0;
                if (ReadProcessMemory(state.hProcess, (LPCVOID)(obj + state.profile->eqIndexOffset), &index, sizeof(index), nullptr) &&
                    index < DECKS)
                    state.eqObjects[index] = obj;
            }
        }
    }
}

// Follow every pointer chain to the current address of its value.
void ResolvePackets(ReaderState &state)
{
    const auto now = std::chrono::steady_clock::now();
    if (state.profile->eqVtableRva && !EqObjectsValid(state) && now - state.eqSearchedAt >= EQ_SEARCH_INTERVAL)
        LocateEqObjects(state);

    state.packets.clear();
    for (const Chain &chain : state.profile->chains)
    {
        uintptr_t addr = 0;
        if (chain.source == Source::Chain)
            addr = FindDMAAddy(state.hProcess, state.base + chain.baseOffset, chain.offsets);
        else if (chain.source == Source::Eq && state.eqObjects[chain.offsets[0]])
            addr = state.eqObjects[chain.offsets[0]] + chain.offsets[1];
        state.packets.push_back({chain.type, addr});
    }
    state.resolvedAt = now;
}

bool InitReader(ReaderState &state)
{
    DWORD procId = GetProcId(L"rekordbox.exe");
    if (procId == 0) return false;

    uintptr_t base = GetModuleBaseAddress(procId, L"rekordbox.exe");
    if (base == 0) return false;

    HANDLE hProc = OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_INFORMATION | SYNCHRONIZE, FALSE, procId);
    if (hProc == NULL) return false;

    const std::wstring version = ProcessVersion(hProc);
    const Profile *profile = FindProfile(version);
    if (!profile)
    {
        // Unknown version: its offsets would read garbage. Wait for a supported rekordbox.
        static std::wstring reported;
        if (reported != version)
        {
            fwprintf(stderr, L"rekordbox-reader: rekordbox %ls is not supported\n", version.c_str());
            reported = version;
        }
        CloseHandle(hProc);
        return false;
    }

    if (state.hProcess) CloseHandle(state.hProcess);
    state.hProcess = hProc;
    state.base = base;
    state.profile = profile;
    for (uintptr_t &obj : state.eqObjects) obj = 0;
    state.eqSearchedAt = {};
    ResolvePackets(state);

    state.initialized = true;
    return true;
}

// Current values as doubles (NaN = not available or not readable right now).
std::vector<double> getData(ReaderState &state)
{
    std::vector<double> data;
    for (const auto &packet : state.packets)
    {
        unsigned char raw[8] = {};
        const size_t size = packet.type == Type::F64 ? 8 : packet.type == Type::U8 ? 1 : 4;
        if (!packet.addr || !ReadProcessMemory(state.hProcess, (LPCVOID)packet.addr, raw, size, nullptr))
        {
            data.push_back(std::nan(""));
            continue;
        }
        switch (packet.type)
        {
        case Type::F32: { float v; std::memcpy(&v, raw, 4); data.push_back(v); break; }
        case Type::F64: { double v; std::memcpy(&v, raw, 8); data.push_back(v); break; }
        case Type::U8: data.push_back(raw[0] ? 1.0 : 0.0); break;
        case Type::U32: { uint32_t v; std::memcpy(&v, raw, 4); data.push_back(v); break; }
        }
    }
    return data;
}

// --- Node addon ---

struct Work
{
    Persistent<Function> callback;
    uv_async_t async;
    std::mutex dataMutex;
    std::vector<double> data;
    std::atomic<bool> disconnected{false};
};

// Bitwise equality: NaN (value not available) must compare equal to NaN, or an
// unavailable value would count as a change on every reading.
static bool SameValues(const std::vector<double> &a, const std::vector<double> &b)
{
    return a.size() == b.size() && std::memcmp(a.data(), b.data(), a.size() * sizeof(double)) == 0;
}

void AsyncCb(uv_async_t *handle)
{
    Isolate *isolate = Isolate::GetCurrent();
    HandleScope scope(isolate);
    Work *work = static_cast<Work *>(handle->data);

    Local<Function> callback = Local<Function>::New(isolate, work->callback);

    if (work->disconnected.load())
    {
        work->disconnected.store(false);
        Local<Value> argv[1] = {Null(isolate)};
        callback->Call(isolate->GetCurrentContext(), isolate->GetCurrentContext()->Global(), 1, argv);
        return;
    }

    std::vector<double> snapshot;
    {
        std::lock_guard<std::mutex> lock(work->dataMutex);
        snapshot = work->data;
    }

    // Per deck: fader, time, tempo, playing, song id, low, mid, high (see Profile).
    const size_t count = DECKS * VALUES_PER_DECK;
    Local<ArrayBuffer> buf = ArrayBuffer::New(isolate, count * sizeof(double));
    double *ptr = static_cast<double *>(buf->Data());
    for (size_t i = 0; i < count; i++)
        ptr[i] = i < snapshot.size() ? snapshot[i] : std::nan("");

    Local<Float64Array> arr = Float64Array::New(buf, 0, count);
    Local<Value> argv[1] = {arr};
    callback->Call(isolate->GetCurrentContext(), isolate->GetCurrentContext()->Global(), 1, argv);
}

// Reader thread. Runs on its own thread, not the libuv pool: it never returns, and
// the pool's few threads are shared with file system and DNS work.
void ReadLoop(Work *work)
{
    ReaderState state;

    while (true)
    {
        if (!state.initialized)
        {
            if (!InitReader(state))
            {
                std::this_thread::sleep_for(std::chrono::seconds(2));
                continue;
            }
        }

        if (WaitForSingleObject(state.hProcess, 0) == WAIT_OBJECT_0)
        {
            // Process exited — send null and reset
            work->disconnected = true;
            uv_async_send(&work->async);
            CloseHandle(state.hProcess);
            state.hProcess = nullptr;
            state.initialized = false;
            std::this_thread::sleep_for(std::chrono::seconds(2));
            continue;
        }

        if (std::chrono::steady_clock::now() - state.resolvedAt >= RESOLVE_INTERVAL)
            ResolvePackets(state);

        std::vector<double> data = getData(state);
        bool changed = false;
        {
            std::lock_guard<std::mutex> lock(work->dataMutex);
            if (!SameValues(work->data, data))
            {
                work->data = data;
                changed = true;
            }
        }
        if (changed)
            uv_async_send(&work->async);

        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }

    if (state.hProcess) CloseHandle(state.hProcess);
}

void trackChanges(const FunctionCallbackInfo<Value> &args)
{
    Isolate *isolate = args.GetIsolate();

    Local<Function> callback = Local<Function>::Cast(args[0]);

    Work *work = new Work();
    work->callback.Reset(isolate, callback);
    uv_async_init(node::GetCurrentEventLoop(isolate), &work->async, AsyncCb);
    work->async.data = work;

    std::thread(ReadLoop, work).detach();
}

void Init(Local<Object> exports, Local<Object> module)
{
    NODE_SET_METHOD(module, "exports", trackChanges);
}

NODE_MODULE(addon, Init)
