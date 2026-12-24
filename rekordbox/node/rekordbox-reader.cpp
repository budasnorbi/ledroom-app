// Node-API (node-addon-api) addon: ABI-stable, so one build loads in any Node
// or Electron version that has Node-API 8, without an Electron-specific rebuild.
#include <napi.h>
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
#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/mman.h>
#include <unistd.h>
#endif

#include "deckstate.h"

// Pause between readings: ~500 readings/s, without keeping a CPU core busy.
static const auto READ_INTERVAL = std::chrono::milliseconds(2);
// While no StemMixer publishes the mapping, retry the open once a second.
static const auto RETRY_OPEN_INTERVAL = std::chrono::seconds(1);
// Unreadable for this long after a good reading, the publisher counts as gone.
static const auto GONE_AFTER = std::chrono::milliseconds(100);

// One subscription. Owned jointly by its reader thread and the thread-safe
// function's finalizer (refs = 2): the thread drops its ref when it leaves its
// loop, the finalizer when Node-API has released the function; the last one
// deletes. `stopped` and `pending` are only changed under `lock`.
struct Work
{
    std::mutex lock;                 // data is written by the reader thread, read on the JS thread
    std::condition_variable wake;    // Stop wakes the thread from its sleep
    bool stopped = false;
    bool pending = false;            // a call into JS is queued: later data only replaces `data`
    bool tsfnGone = false;           // finalized or closing: the thread must not touch tsfn again
    std::atomic<int> refs{2};
    std::vector<unsigned char> data; // latest DeckStateBlock; empty = rekordbox not running
    Napi::ThreadSafeFunction tsfn;
    bool fullState = false;          // true: pass the whole block as an object (trackState)
    uint64_t id = 0;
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
// between version and deckCount).
static bool PayloadEqual(const DeckStateBlock &a, const DeckStateBlock &b)
{
    constexpr size_t kSeq = offsetof(DeckStateBlock, seq);
    constexpr size_t kAfter = offsetof(DeckStateBlock, deckCount);
    return memcmp(&a, &b, kSeq) == 0 &&
           memcmp(reinterpret_cast<const char *>(&a) + kAfter,
                  reinterpret_cast<const char *>(&b) + kAfter,
                  sizeof(DeckStateBlock) - kAfter) == 0;
}

// The legacy 16-value array (ChangeIndexes in index.d.ts): fader, position,
// bpm, playing, contentId, eqLow/Mid/Hi for decks 1-2. Every uint32 field fits
// a double exactly.
static Napi::Value BuildChanges(Napi::Env env, const DeckStateBlock &blk)
{
    Napi::Array arr = Napi::Array::New(env, 16);
    uint32_t index = 0;
    for (uint32_t d = 0; d < 2; d++)
    {
        const DeckState &ds = blk.deck[d];
        arr.Set(index++, Napi::Number::New(env, ds.fader));
        arr.Set(index++, Napi::Number::New(env, ds.positionSec));
        arr.Set(index++, Napi::Number::New(env, ds.bpm));
        arr.Set(index++, Napi::Boolean::New(env, ds.playing != 0));
        arr.Set(index++, Napi::Number::New(env, static_cast<double>(ds.contentId)));
        arr.Set(index++, Napi::Number::New(env, ds.eqLow));
        arr.Set(index++, Napi::Number::New(env, ds.eqMid));
        arr.Set(index++, Napi::Number::New(env, ds.eqHi));
    }
    return arr;
}

// The full block as an object (trackState). Fields stay raw exactly as the
// block holds them; a field only means anything while its kDsValid* bit in
// valid (or kDsValidCrossfader in validGlobal) is set.
static Napi::Value BuildState(Napi::Env env, const DeckStateBlock &blk)
{
    Napi::Object state = Napi::Object::New(env);
    state.Set("deckCount", Napi::Number::New(env, static_cast<double>(blk.deckCount)));
    state.Set("crossfader", Napi::Number::New(env, blk.crossfader));
    state.Set("validGlobal", Napi::Number::New(env, static_cast<double>(blk.validGlobal)));

    Napi::Array decks = Napi::Array::New(env, kDeckStateDecks);
    for (uint32_t d = 0; d < kDeckStateDecks; d++)
    {
        const DeckState &ds = blk.deck[d];
        Napi::Object deck = Napi::Object::New(env);
        deck.Set("positionSec", Napi::Number::New(env, ds.positionSec));
        deck.Set("bpm", Napi::Number::New(env, ds.bpm));
        deck.Set("pitchPercent", Napi::Number::New(env, ds.pitchPercent));
        deck.Set("contentId", Napi::Number::New(env, static_cast<double>(ds.contentId)));
        deck.Set("playing", Napi::Boolean::New(env, ds.playing != 0));
        deck.Set("fader", Napi::Number::New(env, ds.fader));
        deck.Set("trim", Napi::Number::New(env, ds.trim));
        deck.Set("eqHi", Napi::Number::New(env, ds.eqHi));
        deck.Set("eqMid", Napi::Number::New(env, ds.eqMid));
        deck.Set("eqLow", Napi::Number::New(env, ds.eqLow));
        deck.Set("cfx", Napi::Number::New(env, ds.cfx));
        Napi::Array stems = Napi::Array::New(env, 4);
        for (uint32_t s = 0; s < 4; s++)
            stems.Set(s, Napi::Number::New(env, ds.stems[s]));
        deck.Set("stems", stems);
        deck.Set("valid", Napi::Number::New(env, static_cast<double>(ds.valid)));
        decks.Set(d, deck);
    }
    state.Set("decks", decks);
    return state;
}

// JS thread: hands the newest data to the callback (calls queued before Stop
// are dropped). env is null while Node-API tears the function down.
static void CallJs(Napi::Env env, Napi::Function callback, Work *work, std::nullptr_t *)
{
    if (env == nullptr || callback == nullptr)
        return;
    std::vector<unsigned char> data;
    {
        std::lock_guard<std::mutex> guard(work->lock);
        work->pending = false;
        if (work->stopped)
            return;
        data = work->data;
    }
    // No publisher: trackChanges gets an empty array, trackState null.
    if (data.size() < sizeof(DeckStateBlock))
    {
        callback.Call({work->fullState ? env.Null() : Napi::Array::New(env, 0)});
        return;
    }
    DeckStateBlock blk;
    memcpy(&blk, data.data(), sizeof(blk));
    callback.Call({work->fullState ? BuildState(env, blk) : BuildChanges(env, blk)});
}

using Tsfn = Napi::TypedThreadSafeFunction<Work, std::nullptr_t, CallJs>;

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

// Reader thread side: stores `blk` (null = no publisher) and queues one call
// into JS unless one is queued already (JS then gets the newest values only).
// False once stopped.
static bool Publish(Work *work, Tsfn &tsfn, const DeckStateBlock *blk)
{
    std::lock_guard<std::mutex> guard(work->lock);
    if (work->stopped)
        return false;
    if (blk)
        work->data.assign(reinterpret_cast<const unsigned char *>(blk),
                          reinterpret_cast<const unsigned char *>(blk) + sizeof(*blk));
    else
        work->data.clear();
    if (!work->pending)
    {
        if (tsfn.NonBlockingCall() != napi_ok)
        {
            // napi_closing: the environment is shutting down. Node-API then forbids any
            // further call on this function, Release included.
            work->tsfnGone = true;
            return false;
        }
        work->pending = true;
    }
    return true;
}

// Sleeps `d`; false once the subscription is stopped.
template <class D>
static bool Pause(Work *work, D d)
{
    std::unique_lock<std::mutex> lk(work->lock);
    return !work->wake.wait_for(lk, d, [work] { return work->stopped; });
}

// Runs on its own thread (not the libuv pool, which file system and DNS work share).
static void ReadLoop(Work *work, Tsfn tsfn)
{
    DeckStateBlock last{};
    bool haveData = false;
    bool reportedEmpty = false;
    auto lastRead = std::chrono::steady_clock::now();
    for (;;)
    {
        DeckStateBlock blk{};
        const bool ok = ReadOnce(&blk);
        const auto now = std::chrono::steady_clock::now();
        if (ok)
            lastRead = now;
        else if (haveData && now - lastRead < GONE_AFTER)
        {
            // The writer may only be held up in the middle of a publish.
            if (!Pause(work, READ_INTERVAL))
                break;
            continue;
        }
        if (!ok)
        {
            // No publisher: report it once, then look again once a second.
            if (haveData || !reportedEmpty)
            {
                haveData = false;
                reportedEmpty = true;
                if (!Publish(work, tsfn, nullptr))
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
            if (!Publish(work, tsfn, &blk))
                break;
        }
        if (!Pause(work, READ_INTERVAL))
            break;
    }
    // Our thread's hold on the function: once released, Node-API finalizes it
    // and the event loop no longer waits on this subscription.
    {
        // Under the lock: Finalize (environment teardown without a Stop) marks the function
        // gone first, and then it must not be released again.
        std::lock_guard<std::mutex> guard(work->lock);
        if (!work->tsfnGone)
            tsfn.Release();
    }
    Release(work);
}

// Finalizer (JS thread): the function is gone; also runs at environment shutdown
// without a Stop, so stop the thread here too.
static void Finalize(Napi::Env, void *, Work *work)
{
    {
        std::lock_guard<std::mutex> guard(work->lock);
        work->tsfnGone = true;
        work->stopped = true;
    }
    work->wake.notify_all();
    g_subscriptions.erase(work->id);
    Release(work);
}

// The function trackChanges/trackState return. Idempotent.
static Napi::Value Stop(const Napi::CallbackInfo &info)
{
    const auto id = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(info.Data()));
    auto it = g_subscriptions.find(id);
    if (it == g_subscriptions.end())
        return info.Env().Undefined();
    Work *work = it->second;
    g_subscriptions.erase(it);
    {
        std::lock_guard<std::mutex> guard(work->lock);
        work->stopped = true;
    }
    work->wake.notify_all(); // the thread leaves its loop and releases the function
    return info.Env().Undefined();
}

static Napi::Value StartPolling(const Napi::CallbackInfo &info, bool fullState)
{
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsFunction())
    {
        Napi::TypeError::New(env, "rekordbox-reader: expected a callback function").ThrowAsJavaScriptException();
        return env.Undefined();
    }
    const uint64_t id = g_nextId++;
    Napi::Function stop = Napi::Function::New(env, Stop, "stop", reinterpret_cast<void *>(static_cast<uintptr_t>(id)));
    if (env.IsExceptionPending())
        return env.Undefined();

    Work *work = new Work();
    work->fullState = fullState;
    work->id = id;
    // queue size 0 = unlimited (Publish keeps at most one call queued), one thread (the reader)
    Tsfn tsfn = Tsfn::New(env, info[0].As<Napi::Function>(), "rekordbox-reader", 0, 1, work, Finalize, static_cast<void *>(nullptr));
    if (env.IsExceptionPending())
    {
        delete work;
        return env.Undefined();
    }
    g_subscriptions[id] = work;
    std::thread(ReadLoop, work, tsfn).detach();
    return stop;
}

static Napi::Value TrackChanges(const Napi::CallbackInfo &info)
{
    return StartPolling(info, false);
}

static Napi::Value TrackState(const Napi::CallbackInfo &info)
{
    return StartPolling(info, true);
}

static Napi::Object Init(Napi::Env env, Napi::Object exports)
{
    exports.Set("trackChanges", Napi::Function::New(env, TrackChanges, "trackChanges"));
    exports.Set("trackState", Napi::Function::New(env, TrackState, "trackState"));
    return exports;
}

NODE_API_MODULE(rekordbox_reader, Init)
