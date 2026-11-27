#define NOMINMAX
#include <uv.h>
#include <node.h>
#include <filesystem>
#include <iostream>
#include <variant>
#include <iostream>
#include <chrono>
#include <thread>

using namespace v8;

typedef std::vector<unsigned char> *(*DLLFunction1)();

std::string GetCurrentDirectory()
{
    char buffer[MAX_PATH];
    GetModuleFileNameA(NULL, buffer, MAX_PATH);
    std::string::size_type pos = std::string(buffer).find_last_of("\\/");

    return std::string(buffer).substr(0, pos);
}

#include <mutex>

// Bytes of one reading: per deck fader (float), time (double), tempo (float),
// playing (bool), song id (u32), low/mid/high knobs (double).
static const size_t DECK_BYTES = 4 + 8 + 4 + 1 + 4 + 8 * 3;
static const size_t DATA_BYTES = 2 * DECK_BYTES;
// Pause between readings: ~500 readings/s, without keeping a CPU core busy.
static const auto READ_INTERVAL = std::chrono::milliseconds(2);

struct Work
{
    uv_work_t request;
    Persistent<Function> callback;
    uv_async_t async;
    std::mutex lock;                 // data is written by the reader thread, read on the JS thread
    std::vector<unsigned char> data; // latest reading; empty = rekordbox not running
};

// reader.dll next to this addon (Electron app) or in the package root (build/Release/../..).
static std::wstring FindReaderDll()
{
    HMODULE self = nullptr;
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                       reinterpret_cast<LPCWSTR>(&FindReaderDll), &self);
    wchar_t buffer[MAX_PATH];
    GetModuleFileNameW(self, buffer, MAX_PATH);
    // The module path may be in \\?\ form, where Windows doesn't resolve "..": normalize it here.
    const std::filesystem::path dir = std::filesystem::path(buffer).parent_path();
    for (const auto &candidate : {dir / L"reader.dll", (dir / L".." / L".." / L"reader.dll").lexically_normal()})
    {
        if (std::filesystem::exists(candidate))
            return candidate.wstring();
    }
    return (dir / L"reader.dll").wstring();
}

template <typename T>
T extract(const std::vector<unsigned char> &buffer, uint8_t &offset)
{
    if (offset + sizeof(T) > buffer.size())
    {
        throw std::out_of_range("Offset out of range for extraction");
    }

    T value;
    std::memcpy(&value, buffer.data() + offset, sizeof(T));
    offset += sizeof(T); // Increment the offset
    return value;
}

void AsyncCb(uv_async_t *handle)
{
    Isolate *isolate = Isolate::GetCurrent();
    HandleScope scope(isolate);
    Work *work = static_cast<Work *>(handle->data);
    std::vector<unsigned char> data;
    {
        std::lock_guard<std::mutex> guard(work->lock);
        data = work->data;
    }

    Local<Function> callback = Local<Function>::New(isolate, work->callback);
    // An empty array tells the caller that rekordbox is not running.
    if (data.size() < DATA_BYTES)
    {
        Local<Value> argv[1] = {Array::New(isolate, 0)};
        callback->Call(isolate->GetCurrentContext(), isolate->GetCurrentContext()->Global(), 1, argv);
        return;
    }
    Local<Array> arr = Array::New(isolate, 16);

    uint8_t offset = 0;
    uint8_t index = 0;
    for (uint8_t i = 0; i < 2; i++)
    {
        // CHANNEL FADER
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<float>(data, offset)));
        // Time
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<double>(data, offset)));
        // Tempo
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<float>(data, offset)));
        // ISPLAYING
        arr->Set(isolate->GetCurrentContext(), index++, Boolean::New(isolate, extract<bool>(data, offset)));
        // SONGID
        arr->Set(isolate->GetCurrentContext(), index++, Integer::New(isolate, extract<uint32_t>(data, offset)));
        // LOW KNOB
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<double>(data, offset)));
        // MID KNOB
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<double>(data, offset)));
        // HIGH KNOB
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<double>(data, offset)));
    }

    Local<Value> argv[1] = {arr};
    callback->Call(isolate->GetCurrentContext(), isolate->GetCurrentContext()->Global(), 1, argv);
}

// Reader thread: reads rekordbox through reader.dll and wakes the JS thread on changes.
// Runs on its own thread (not the libuv pool, which file system and DNS work share).
static void ReadLoop(Work *work)
{
    const std::wstring dllPath = FindReaderDll();
    HMODULE dllHandle = LoadLibraryW(dllPath.c_str());
    if (!dllHandle)
    {
        fwprintf(stderr, L"rekordbox-reader: cannot load %ls\n", dllPath.c_str());
        return;
    }
    DLLFunction1 getData = (DLLFunction1)GetProcAddress(dllHandle, "getData");
    if (!getData)
    {
        fprintf(stderr, "rekordbox-reader: getData not found in reader.dll\n");
        FreeLibrary(dllHandle);
        return;
    }

    std::vector<unsigned char> last;
    bool first = true;
    while (true)
    {
        const std::vector<unsigned char> current = *getData();
        if (first || current != last)
        {
            first = false;
            last = current;
            {
                std::lock_guard<std::mutex> guard(work->lock);
                work->data = current;
            }
            uv_async_send(&work->async);
        }
        std::this_thread::sleep_for(READ_INTERVAL);
    }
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