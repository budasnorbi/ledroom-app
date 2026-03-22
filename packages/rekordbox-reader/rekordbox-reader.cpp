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

struct Work
{
    uv_work_t request;
    Persistent<Function> callback;
    uv_async_t async;
    std::vector<unsigned char> data; // Changed to store the data directly
};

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

    Local<Function> callback = Local<Function>::New(isolate, work->callback);
    Local<Array> arr = Array::New(isolate, 16);

    uint8_t offset = 0;
    uint8_t index = 0;
    for (uint8_t i = 0; i < 2; i++)
    {
        // CHANNEL FADER
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<float>(work->data, offset)));
        // Time
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<double>(work->data, offset)));
        // Tempo
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<float>(work->data, offset)));
        // ISPLAYING
        arr->Set(isolate->GetCurrentContext(), index++, Boolean::New(isolate, extract<bool>(work->data, offset)));
        // SONGID
        arr->Set(isolate->GetCurrentContext(), index++, Integer::New(isolate, extract<uint32_t>(work->data, offset)));
        // LOW KNOB
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<double>(work->data, offset)));
        // MID KNOB
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<double>(work->data, offset)));
        // HIGH KNOB
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, extract<double>(work->data, offset)));
    }

    Local<Value> argv[1] = {arr};
    callback->Call(isolate->GetCurrentContext(), isolate->GetCurrentContext()->Global(), 1, argv);
}

void WorkAsync(uv_work_t *req)
{
    std::string filePath = "node_modules/rekordbox-reader/reader.dll";
    std::filesystem::path absolutePath = std::filesystem::absolute(filePath);

    std::wstring wstrAbsolutePath = absolutePath.wstring();

    int requiredSize = WideCharToMultiByte(CP_UTF8, 0, wstrAbsolutePath.c_str(), -1, nullptr, 0, nullptr, nullptr);
    std::string strAbsolutePath(requiredSize, 0);
    WideCharToMultiByte(CP_UTF8, 0, wstrAbsolutePath.c_str(), -1, strAbsolutePath.data(), requiredSize, nullptr, nullptr);

    Work *work = static_cast<Work *>(req->data);
    HMODULE dllHandle = nullptr;

    while (true)
    {
        if (!dllHandle)
        {
            dllHandle = LoadLibrary(strAbsolutePath.c_str());
            if (dllHandle == NULL)
            {
                printf("dll error\n");
                return;
            }
        }

        DLLFunction1 getData = (DLLFunction1)GetProcAddress(dllHandle, "getData");
        if (getData == NULL)
        {
            printf("getData error\n");
            if (dllHandle)
            {
                FreeLibrary(dllHandle);
                dllHandle = nullptr;
            }
            continue;
        }

        std::vector<unsigned char> *data = getData();

        if (work->data != *data)
        {
            work->data = *data;
            uv_async_send(&work->async);
        }

        // std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }

    if (dllHandle)
    {
        FreeLibrary(dllHandle);
    }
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

    // Parse the arguments: callback function and loop condition.
    Local<Function> callback = Local<Function>::Cast(args[0]);
    bool condition = args[1]->BooleanValue(isolate);

    // Create a Work object to pass to the worker thread.
    Work *work = new Work();
    work->request.data = work;
    work->callback.Reset(isolate, callback);
    uv_async_init(uv_default_loop(), &work->async, AsyncCb);
    work->async.data = work;

    // Start the worker thread and pass it the Work object.
    uv_queue_work(uv_default_loop(), &work->request, WorkAsync, WorkAsyncComplete);
}

void Init(Local<Object> exports, Local<Object> module)
{
    NODE_SET_METHOD(module, "exports", trackChanges);
}

NODE_MODULE(addon, Init)