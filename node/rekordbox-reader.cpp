// uv.h pulls in the Windows headers in the order node-gyp wants; including
// Windows.h here first would clash with its winsock2.h. NOMINMAX is already
// defined by node-gyp.
#include <uv.h>
#include <node.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#ifndef _WIN32
#include <fcntl.h>
#include <sys/mman.h>
#include <unistd.h>
#endif

#include "deckstate.h"

using namespace v8;

// Pause between readings: ~500 readings/s, without keeping a CPU core busy.
static const auto READ_INTERVAL = std::chrono::milliseconds(2);
// While no StemMixer publishes the mapping, retry the open once a second.
static const auto RETRY_OPEN_INTERVAL = std::chrono::seconds(1);

// One subscription. Owned jointly by its reader thread and its uv_async handle
// (refs = 2): the thread drops its ref when it leaves its loop, the handle in
// uv_close's callback; the last one deletes. `stopped` is only changed under
// `lock`, and the thread sends wake-ups under the same lock, so no
// uv_async_send can land after Stop has closed the handle.
struct Work
{
    uv_async_t async;
    std::mutex lock;                 // data is written by the reader thread, read on the JS thread
    std::condition_variable wake;    // Stop wakes the thread from its sleep
    bool stopped = false;
    std::atomic<int> refs{2};
    std::vector<unsigned char> data; // latest DeckStateBlock; empty = rekordbox not running
    Persistent<Function> callback;
    bool fullState = false;          // true: pass the whole block as an object (trackState)
};

static void Release(Work *work)
{
    if (--work->refs == 0)
        delete work;
}

// Live subscriptions by id. A stop function holds the id, not the pointer, so
// calling it again after the Work is gone (or once its address is reused) does
// nothing. JS thread only.
static std::map<uint64_t, Work *> g_subscriptions;
static uint64_t g_nextId = 1;

// Seqlock copy (deckstate.h): copy and retry while seq is odd or changed.
static bool CopyBlock(const volatile DeckStateBlock *blk, DeckStateBlock *out)
{
    for (int attempt = 0; attempt < 1000; ++attempt)
    {
        const auto before = blk->seq;
        if (before & 1)
        {
            std::this_thread::yield();
            continue;
        }
        std::atomic_thread_fence(std::memory_order_seq_cst);
        memcpy(out, const_cast<const DeckStateBlock *>(blk), sizeof(*out));
        std::atomic_thread_fence(std::memory_order_seq_cst);
        if (before == blk->seq)
            return out->magic == kDeckStateMagic && out->version == kDeckStateVersion;
        std::this_thread::yield();
    }
    return false;
}

// Everything except the seqlock counter: the writer bumps seq on every publish,
// so change detection must compare the payload around it (deckstate.h: seq sits
// between version and deckCount). The first version compared [0, deckCount),
// which includes seq, so every publish (each 5 ms) looked like a change.
static bool PayloadEqual(const DeckStateBlock &a, const DeckStateBlock &b)
{
    constexpr size_t kSeq = offsetof(DeckStateBlock, seq);
    constexpr size_t kAfter = offsetof(DeckStateBlock, deckCount);
    return memcmp(&a, &b, kSeq) == 0 &&
           memcmp(reinterpret_cast<const char *>(&a) + kAfter,
                  reinterpret_cast<const char *>(&b) + kAfter,
                  sizeof(DeckStateBlock) - kAfter) == 0;
}

static void SetField(Isolate *isolate, Local<Context> ctx, Local<Object> obj, const char *key, Local<Value> value)
{
    obj->Set(ctx, String::NewFromUtf8(isolate, key).ToLocalChecked(), value);
}

// The legacy 16-value array (ChangeIndexes in index.d.ts): fader, position,
// bpm, playing, contentId, eqLow/Mid/Hi for decks 1-2. The uint32 fields are
// cast to double explicitly: every value fits a double exactly (all are
// below 2^53), and this keeps JS seeing plain numbers either way.
static Local<Value> BuildChanges(Isolate *isolate, Local<Context> ctx, const DeckStateBlock &blk)
{
    Local<Array> arr = Array::New(isolate, 16);

    uint32_t index = 0;
    for (uint32_t d = 0; d < 2; d++)
    {
        const DeckState &ds = blk.deck[d];
        // CHANNEL FADER
        arr->Set(ctx, index++, Number::New(isolate, ds.fader));
        // Time
        arr->Set(ctx, index++, Number::New(isolate, ds.positionSec));
        // Tempo
        arr->Set(ctx, index++, Number::New(isolate, ds.bpm));
        // ISPLAYING
        arr->Set(ctx, index++, Boolean::New(isolate, ds.playing != 0));
        // SONGID
        arr->Set(ctx, index++, Number::New(isolate, static_cast<double>(ds.contentId)));
        // LOW KNOB
        arr->Set(ctx, index++, Number::New(isolate, ds.eqLow));
        // MID KNOB
        arr->Set(ctx, index++, Number::New(isolate, ds.eqMid));
        // HIGH KNOB
        arr->Set(ctx, index++, Number::New(isolate, ds.eqHi));
    }
    return arr;
}

// The full block as an object (trackState). Fields stay raw exactly as the
// block holds them; a field only means anything while its kDsValid* bit in
// valid (or kDsValidCrossfader in validGlobal) is set.
static Local<Value> BuildState(Isolate *isolate, Local<Context> ctx, const DeckStateBlock &blk)
{
    Local<Object> state = Object::New(isolate);
    SetField(isolate, ctx, state, "deckCount", Number::New(isolate, static_cast<double>(blk.deckCount)));
    SetField(isolate, ctx, state, "crossfader", Number::New(isolate, blk.crossfader));
    SetField(isolate, ctx, state, "validGlobal", Number::New(isolate, static_cast<double>(blk.validGlobal)));

    Local<Array> decks = Array::New(isolate, kDeckStateDecks);
    for (uint32_t d = 0; d < kDeckStateDecks; d++)
    {
        const DeckState &ds = blk.deck[d];
        Local<Object> deck = Object::New(isolate);
        SetField(isolate, ctx, deck, "positionSec", Number::New(isolate, ds.positionSec));
        SetField(isolate, ctx, deck, "bpm", Number::New(isolate, ds.bpm));
        SetField(isolate, ctx, deck, "pitchPercent", Number::New(isolate, ds.pitchPercent));
        SetField(isolate, ctx, deck, "contentId", Number::New(isolate, static_cast<double>(ds.contentId)));
        SetField(isolate, ctx, deck, "playing", Boolean::New(isolate, ds.playing != 0));
        SetField(isolate, ctx, deck, "fader", Number::New(isolate, ds.fader));
        SetField(isolate, ctx, deck, "trim", Number::New(isolate, ds.trim));
        SetField(isolate, ctx, deck, "eqHi", Number::New(isolate, ds.eqHi));
        SetField(isolate, ctx, deck, "eqMid", Number::New(isolate, ds.eqMid));
        SetField(isolate, ctx, deck, "eqLow", Number::New(isolate, ds.eqLow));
        SetField(isolate, ctx, deck, "cfx", Number::New(isolate, ds.cfx));
        Local<Array> stems = Array::New(isolate, 4);
        for (int s = 0; s < 4; s++)
            stems->Set(ctx, s, Number::New(isolate, ds.stems[s]));
        SetField(isolate, ctx, deck, "stems", stems);
        SetField(isolate, ctx, deck, "valid", Number::New(isolate, static_cast<double>(ds.valid)));
        decks->Set(ctx, d, deck);
    }
    SetField(isolate, ctx, state, "decks", decks);
    return state;
}

void AsyncCb(uv_async_t *handle)
{
    Isolate *isolate = Isolate::GetCurrent();
    HandleScope scope(isolate);
    Work *work = static_cast<Work *>(handle->data);
    std::vector<unsigned char> data;
    {
        std::lock_guard<std::mutex> guard(work->lock);
        if (work->stopped)
            return;
        data = work->data;
    }

    Local<Function> callback = Local<Function>::New(isolate, work->callback);
    Local<Context> ctx = isolate->GetCurrentContext();
    // No publisher: trackChanges gets an empty array, trackState null.
    if (data.size() < sizeof(DeckStateBlock))
    {
        Local<Value> argv[1] = {work->fullState
                                    ? Local<Value>(Null(isolate))
                                    : Local<Value>(Array::New(isolate, 0))};
        callback->Call(ctx, ctx->Global(), 1, argv);
        return;
    }
    DeckStateBlock blk;
    memcpy(&blk, data.data(), sizeof(blk));

    Local<Value> argv[1] = {work->fullState ? BuildState(isolate, ctx, blk)
                                            : BuildChanges(isolate, ctx, blk)};
    callback->Call(ctx, ctx->Global(), 1, argv);
}

// One snapshot of the published block; false while no StemMixer publishes.
#ifdef _WIN32
static bool ReadOnce(DeckStateBlock *blk)
{
    // Re-open every poll: while we hold a handle the mapping object outlives
    // StemMixer, so a cached handle would pin the dead block and miss a
    // restarted rekordbox.
    bool ok = false;
    HANDLE mapping = OpenFileMappingW(FILE_MAP_READ, FALSE, kDeckStateMappingName);
    if (mapping)
    {
        void *view = MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, sizeof(DeckStateBlock));
        if (view)
        {
            ok = CopyBlock(static_cast<const volatile DeckStateBlock *>(view), blk);
            UnmapViewOfFile(view);
        }
        CloseHandle(mapping);
    }
    return ok;
}
#else
// macOS: the shm segment outlives StemMixer, so the block only counts while its
// writer holds the fcntl lock on deckstate.lock (deckstate.h); F_GETLK only asks.
static bool WriterAlive()
{
    static const std::string path = std::string(getenv("HOME") ? getenv("HOME") : "") +
                                    "/Library/Application Support/StemMixer/" + kDeckStateLockFile;
    int fd = open(path.c_str(), O_RDONLY | O_CLOEXEC);
    if (fd < 0)
        return false;
    struct flock fl {};
    fl.l_type = F_WRLCK;
    fl.l_whence = SEEK_SET;
    const bool held = fcntl(fd, F_GETLK, &fl) == 0 && fl.l_type != F_UNLCK;
    close(fd);
    return held;
}

static bool ReadOnce(DeckStateBlock *blk)
{
    if (!WriterAlive())
        return false;
    int fd = shm_open(kDeckStateShmName, O_RDONLY);
    if (fd < 0)
        return false;
    void *view = mmap(nullptr, sizeof(DeckStateBlock), PROT_READ, MAP_SHARED, fd, 0);
    close(fd);
    if (view == MAP_FAILED)
        return false;
    const bool ok = CopyBlock(static_cast<const volatile DeckStateBlock *>(view), blk);
    munmap(view, sizeof(DeckStateBlock));
    return ok;
}
#endif

// Reader thread: copies the DeckStateBlock StemMixer publishes in
// Local\StemMixerDeckState (macOS: shm /StemMixerDeckState) and wakes the JS
// thread on changes.
// Runs on its own thread (not the libuv pool, which file system and DNS work share).
// Stores `blk` (null = no publisher) and wakes the JS thread, unless stopped.
static bool Publish(Work *work, const DeckStateBlock *blk)
{
    std::lock_guard<std::mutex> guard(work->lock);
    if (work->stopped)
        return false;
    if (blk)
        work->data.assign(reinterpret_cast<const unsigned char *>(blk),
                          reinterpret_cast<const unsigned char *>(blk) + sizeof(*blk));
    else
        work->data.clear();
    uv_async_send(&work->async); // under the lock: Stop cannot close the handle meanwhile
    return true;
}

// Sleeps `d`; false once the subscription is stopped.
template <class D>
static bool Pause(Work *work, D d)
{
    std::unique_lock<std::mutex> lk(work->lock);
    return !work->wake.wait_for(lk, d, [work] { return work->stopped; });
}

static void ReadLoop(Work *work)
{
    DeckStateBlock last{};
    bool haveData = false;
    bool reportedEmpty = false;
    for (;;)
    {
        DeckStateBlock blk{};
        if (!ReadOnce(&blk))
        {
            // No publisher: report the empty array once, then look again once a second.
            if (haveData || !reportedEmpty)
            {
                haveData = false;
                reportedEmpty = true;
                if (!Publish(work, nullptr))
                    break;
            }
            if (!Pause(work, RETRY_OPEN_INTERVAL))
                break;
            continue;
        }
        if (!haveData || !PayloadEqual(blk, last))
        {
            haveData = true;
            last = blk;
            if (!Publish(work, &blk))
                break;
        }
        if (!Pause(work, READ_INTERVAL))
            break;
    }
    Release(work);
}

static void OnClosed(uv_handle_t *handle)
{
    Release(static_cast<Work *>(handle->data));
}

// The function trackChanges/trackState return. Idempotent.
static void Stop(const FunctionCallbackInfo<Value> &args)
{
    const auto id = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(args.Data().As<External>()->Value()));
    auto it = g_subscriptions.find(id);
    if (it == g_subscriptions.end())
        return;
    Work *work = it->second;
    g_subscriptions.erase(it);
    {
        std::lock_guard<std::mutex> guard(work->lock);
        work->stopped = true;
    }
    work->wake.notify_all();
    work->callback.Reset();
    uv_close(reinterpret_cast<uv_handle_t *>(&work->async), OnClosed); // the loop no longer waits on us
}

static void StartPolling(const FunctionCallbackInfo<Value> &args, bool fullState)
{
    Isolate *isolate = args.GetIsolate();
    if (args.Length() < 1 || !args[0]->IsFunction())
    {
        isolate->ThrowException(Exception::TypeError(
            String::NewFromUtf8(isolate, "rekordbox-reader: expected a callback function").ToLocalChecked()));
        return;
    }
    Local<Function> callback = Local<Function>::Cast(args[0]);
    Local<Context> ctx = isolate->GetCurrentContext();

    const uint64_t id = g_nextId++;
    Local<Function> stop;
    if (!Function::New(ctx, Stop, External::New(isolate, reinterpret_cast<void *>(static_cast<uintptr_t>(id)))).ToLocal(&stop))
        return; // exception pending

    Work *work = new Work();
    work->fullState = fullState;
    work->callback.Reset(isolate, callback);
    uv_async_init(node::GetCurrentEventLoop(isolate), &work->async, AsyncCb);
    work->async.data = work;
    g_subscriptions[id] = work;
    std::thread(ReadLoop, work).detach();
    args.GetReturnValue().Set(stop);
}

void trackChanges(const FunctionCallbackInfo<Value> &args)
{
    StartPolling(args, false);
}

void trackState(const FunctionCallbackInfo<Value> &args)
{
    StartPolling(args, true);
}

void Init(Local<Object> exports, Local<Object> module)
{
    NODE_SET_METHOD(exports, "trackChanges", trackChanges);
    NODE_SET_METHOD(exports, "trackState", trackState);
}

NODE_MODULE(addon, Init)
