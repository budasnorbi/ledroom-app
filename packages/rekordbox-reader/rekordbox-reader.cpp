#include <uv.h>
#include <node.h>
#include <windows.h>
#include <TlHelp32.h>
#include <atomic>
#include <chrono>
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

struct Packet
{
    unsigned int size;
    uintptr_t addr;
};

struct ReaderState
{
    HANDLE hProcess = nullptr;
    std::vector<Packet> packets;
    bool initialized = false;
};

bool InitReader(ReaderState &state)
{
    DWORD procId = GetProcId(L"rekordbox.exe");
    if (procId == 0) return false;

    uintptr_t base = GetModuleBaseAddress(procId, L"rekordbox.exe");
    if (base == 0) return false;

    HANDLE hProc = OpenProcess(PROCESS_VM_READ | SYNCHRONIZE, FALSE, procId);
    if (hProc == NULL) return false;

    if (state.hProcess) CloseHandle(state.hProcess);
    state.hProcess = hProc;

    state.packets = {
        // DECK 1
        { sizeof(float),  FindDMAAddy(hProc, base + 0x03F7BCD8, {0xF0, 0x408, 0x0, 0x238, 0x0, 0x410, 0x30, 0xC}) },   // CHANNEL FADER
        { sizeof(double), FindDMAAddy(hProc, base + 0x03FCB738, {0x0, 0x1F8, 0x128, 0x108, 0x138}) },                   // TIME
        { 4,              FindDMAAddy(hProc, base + 0x03FBF5E0, {0x160, 0x130, 0x18, 0x18C}) },                         // TEMPO
        { sizeof(bool),   FindDMAAddy(hProc, base + 0x03FCB738, {0x0, 0x230, 0x188}) },                                 // IS PLAYING
        { 4,              FindDMAAddy(hProc, base + 0x03FACE70, {0x8, 0x98, 0x0, 0x120}) },                             // SONG ID
        { sizeof(double), FindDMAAddy(hProc, base + 0x03FBF5E0, {0xD0, 0x40, 0x20, 0x260}) },                          // LOW KNOB
        { sizeof(double), FindDMAAddy(hProc, base + 0x03FBF5E0, {0xD0, 0x40, 0x20, 0x258}) },                          // MID KNOB
        { sizeof(double), FindDMAAddy(hProc, base + 0x03FBF5E0, {0xD0, 0x40, 0x20, 0x250}) },                          // HIGH KNOB
        // DECK 2
        { sizeof(float),  FindDMAAddy(hProc, base + 0x03FC0220, {0x8, 0x180, 0x28, 0x150, 0x8, 0x410, 0x30, 0x10}) },  // CHANNEL FADER
        { sizeof(double), FindDMAAddy(hProc, base + 0x03FCB738, {0x8, 0x230, 0x138}) },                                 // TIME
        { 4,              FindDMAAddy(hProc, base + 0x03FC04F0, {0x0, 0x58, 0x8, 0x58, 0x24}) },                       // TEMPO
        { sizeof(bool),   FindDMAAddy(hProc, base + 0x03FCB738, {0x8, 0x218, 0x50, 0x108, 0x188}) },                   // IS PLAYING
        { 4,              FindDMAAddy(hProc, base + 0x03F626C8, {0x58, 0x50, 0xB0}) },                                  // SONG ID
        { sizeof(double), FindDMAAddy(hProc, base + 0x03FBF5E0, {0xD8, 0x40, 0x20, 0x260}) },                          // LOW KNOB
        { sizeof(double), FindDMAAddy(hProc, base + 0x03FBF5E0, {0xD8, 0x40, 0x20, 0x258}) },                          // MID KNOB
        { sizeof(double), FindDMAAddy(hProc, base + 0x03FBF5E0, {0xD8, 0x40, 0x20, 0x250}) },                          // HIGH KNOB
    };

    state.initialized = true;
    return true;
}

std::vector<unsigned char> getData(ReaderState &state)
{
    std::vector<unsigned char> data;
    for (const auto &packet : state.packets)
    {
        std::vector<unsigned char> chunk(packet.size);
        ReadProcessMemory(state.hProcess, (LPCVOID)packet.addr, chunk.data(), chunk.size(), nullptr);
        data.insert(data.end(), chunk.begin(), chunk.end());
    }
    return data;
}

// --- Node addon ---

template <typename T>
T extract(const std::vector<unsigned char> &buffer, uint8_t &offset)
{
    T value;
    std::memcpy(&value, buffer.data() + offset, sizeof(T));
    offset += sizeof(T);
    return value;
}

struct Work
{
    uv_work_t request;
    Persistent<Function> callback;
    uv_async_t async;
    std::mutex dataMutex;
    std::vector<unsigned char> data;
    std::atomic<bool> disconnected{false};
};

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

    std::vector<unsigned char> snapshot;
    {
        std::lock_guard<std::mutex> lock(work->dataMutex);
        snapshot = work->data;
    }

    Local<ArrayBuffer> buf = ArrayBuffer::New(isolate, 16 * sizeof(double));
    double *ptr = static_cast<double *>(buf->Data());

    uint8_t offset = 0;
    uint8_t index = 0;
    for (uint8_t i = 0; i < 2; i++)
    {
        ptr[index++] = extract<float>(snapshot, offset);    // CHANNEL FADER
        ptr[index++] = extract<double>(snapshot, offset);   // TIME
        ptr[index++] = extract<float>(snapshot, offset);    // TEMPO
        ptr[index++] = extract<bool>(snapshot, offset);     // IS PLAYING
        ptr[index++] = extract<uint32_t>(snapshot, offset); // SONG ID
        ptr[index++] = extract<double>(snapshot, offset);   // LOW KNOB
        ptr[index++] = extract<double>(snapshot, offset);   // MID KNOB
        ptr[index++] = extract<double>(snapshot, offset);   // HIGH KNOB
    }

    Local<Float64Array> arr = Float64Array::New(buf, 0, 16);
    Local<Value> argv[1] = {arr};
    callback->Call(isolate->GetCurrentContext(), isolate->GetCurrentContext()->Global(), 1, argv);
}

void WorkAsync(uv_work_t *req)
{
    Work *work = static_cast<Work *>(req->data);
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

        std::vector<unsigned char> data = getData(state);
        bool changed = false;
        {
            std::lock_guard<std::mutex> lock(work->dataMutex);
            if (work->data != data)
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

void WorkAsyncComplete(uv_work_t *req, int status)
{
    Work *work = static_cast<Work *>(req->data);
    uv_close(reinterpret_cast<uv_handle_t *>(&work->async), NULL);
    delete work;
}

void trackChanges(const FunctionCallbackInfo<Value> &args)
{
    Isolate *isolate = args.GetIsolate();

    Local<Function> callback = Local<Function>::Cast(args[0]);

    Work *work = new Work();
    work->request.data = work;
    work->callback.Reset(isolate, callback);
    uv_async_init(uv_default_loop(), &work->async, AsyncCb);
    work->async.data = work;

    uv_queue_work(uv_default_loop(), &work->request, WorkAsync, WorkAsyncComplete);
}

void Init(Local<Object> exports, Local<Object> module)
{
    NODE_SET_METHOD(module, "exports", trackChanges);
}

NODE_MODULE(addon, Init)
