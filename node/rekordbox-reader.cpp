// uv.h pulls in the Windows headers in the order node-gyp wants; including
// Windows.h here first would clash with its winsock2.h. NOMINMAX is already
// defined by node-gyp.
#include <uv.h>
#include <node.h>
#include <chrono>
#include <cstring>
#include <mutex>
#include <thread>
#include <vector>

#include "deckstate.h"

using namespace v8;

// Pause between readings: ~500 readings/s, without keeping a CPU core busy.
static const auto READ_INTERVAL = std::chrono::milliseconds(2);
// While no StemMixer publishes the mapping, retry the open once a second.
static const auto RETRY_OPEN_INTERVAL = std::chrono::seconds(1);

struct Work
{
    uv_async_t async;
    std::mutex lock;                 // data is written by the reader thread, read on the JS thread
    std::vector<unsigned char> data; // latest DeckStateBlock; empty = rekordbox not running
    Persistent<Function> callback;
};

// Seqlock copy (deckstate.h): copy and retry while seq is odd or changed.
static bool CopyBlock(const volatile DeckStateBlock *blk, DeckStateBlock *out)
{
    for (int attempt = 0; attempt < 1000; ++attempt)
    {
        const long before = blk->seq;
        if (before & 1)
        {
            Sleep(0);
            continue;
        }
        MemoryBarrier();
        memcpy(out, const_cast<const DeckStateBlock *>(blk), sizeof(*out));
        MemoryBarrier();
        if (before == blk->seq)
            return out->magic == kDeckStateMagic && out->version == kDeckStateVersion;
        Sleep(0);
    }
    return false;
}

// Everything except the seqlock counter: the writer bumps seq on every publish,
// so change detection must compare the payload around it (deckstate.h: seq sits
// between version and deckCount).
static bool PayloadEqual(const DeckStateBlock &a, const DeckStateBlock &b)
{
    constexpr size_t kHead = offsetof(DeckStateBlock, deckCount);
    return memcmp(&a, &b, kHead) == 0 &&
           memcmp(reinterpret_cast<const char *>(&a) + kHead,
                  reinterpret_cast<const char *>(&b) + kHead,
                  sizeof(DeckStateBlock) - kHead) == 0;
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
    if (data.size() < sizeof(DeckStateBlock))
    {
        Local<Value> argv[1] = {Array::New(isolate, 0)};
        callback->Call(isolate->GetCurrentContext(), isolate->GetCurrentContext()->Global(), 1, argv);
        return;
    }
    DeckStateBlock blk;
    memcpy(&blk, data.data(), sizeof(blk));

    Local<Array> arr = Array::New(isolate, 16);

    uint32_t index = 0;
    for (uint32_t d = 0; d < 2; d++)
    {
        const DeckState &ds = blk.deck[d];
        // CHANNEL FADER
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, ds.fader));
        // Time
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, ds.positionSec));
        // Tempo
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, ds.bpm));
        // ISPLAYING
        arr->Set(isolate->GetCurrentContext(), index++, Boolean::New(isolate, ds.playing != 0));
        // SONGID
        arr->Set(isolate->GetCurrentContext(), index++, Integer::New(isolate, ds.contentId));
        // LOW KNOB
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, ds.eqLow));
        // MID KNOB
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, ds.eqMid));
        // HIGH KNOB
        arr->Set(isolate->GetCurrentContext(), index++, Number::New(isolate, ds.eqHi));
    }

    Local<Value> argv[1] = {arr};
    callback->Call(isolate->GetCurrentContext(), isolate->GetCurrentContext()->Global(), 1, argv);
}

// Reader thread: copies the DeckStateBlock StemMixer publishes in
// Local\StemMixerDeckState and wakes the JS thread on changes.
// Runs on its own thread (not the libuv pool, which file system and DNS work share).
static void ReadLoop(Work *work)
{
    DeckStateBlock last{};
    bool haveData = false;
    bool reportedEmpty = false;
    while (true)
    {
        // Re-open every poll: while we hold a handle the mapping object outlives
        // StemMixer, so a cached handle would pin the dead block and miss a
        // restarted rekordbox.
        DeckStateBlock blk{};
        bool ok = false;
        HANDLE mapping = OpenFileMappingW(FILE_MAP_READ, FALSE, kDeckStateMappingName);
        if (mapping)
        {
            void *view = MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, sizeof(DeckStateBlock));
            if (view)
            {
                ok = CopyBlock(static_cast<const volatile DeckStateBlock *>(view), &blk);
                UnmapViewOfFile(view);
            }
            CloseHandle(mapping);
        }

        if (!ok)
        {
            // No publisher: report the empty array once, then look again once a second.
            if (haveData || !reportedEmpty)
            {
                haveData = false;
                reportedEmpty = true;
                {
                    std::lock_guard<std::mutex> guard(work->lock);
                    work->data.clear();
                }
                uv_async_send(&work->async);
            }
            std::this_thread::sleep_for(RETRY_OPEN_INTERVAL);
            continue;
        }

        if (!haveData || !PayloadEqual(blk, last))
        {
            haveData = true;
            last = blk;
            {
                std::lock_guard<std::mutex> guard(work->lock);
                work->data.assign(reinterpret_cast<const unsigned char *>(&blk),
                                  reinterpret_cast<const unsigned char *>(&blk) + sizeof(blk));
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
