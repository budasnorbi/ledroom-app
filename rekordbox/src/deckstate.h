// Deck state that StemMixer publishes for other processes (the Node package in
// node/, tools/deckstate.py). Shared by the DLL and the Node addon; the layout is
// a contract: change it only together with kDeckStateVersion and both readers
// (tools/deckstate_mock.py checks its ctypes copy against kDeckStateBlockSize).
//
// Mapping: CreateFileMappingW(INVALID_HANDLE_VALUE, ..., kDeckStateMappingName),
// kDeckStateMappingSize bytes, written by StemMixer only. macOS: POSIX shared
// memory shm_open(kDeckStateShmName), same size and layout; the one writer holds
// an fcntl(F_SETLK, F_WRLCK) lock on kDeckStateLockFile in StemMixer's support
// folder. The segment outlives its writer: a reader treats the block as live only
// while fcntl(F_GETLK) reports that lock (F_GETLK never takes it).
// Seqlock: the writer increments seq (odd = writing), writes, increments again
// (even). A reader copies the block and retries while seq is odd or changed.
#pragma once
#include <cstdint>

#ifdef _WIN32
constexpr wchar_t kDeckStateMappingName[] = L"Local\\StemMixerDeckState";
// Held by the one StemMixer that writes the block (readers never touch it).
constexpr wchar_t kDeckStateWriterMutexName[] = L"Local\\StemMixerDeckStateWriter";
#else
constexpr char kDeckStateShmName[] = "/StemMixerDeckState";
constexpr char kDeckStateLockFile[] = "deckstate.lock";  // in ~/Library/Application Support/StemMixer
#endif
constexpr uint32_t kDeckStateMappingSize = 4096;
constexpr uint32_t kDeckStateMagic = 0x53444d53;  // 'SMDS' little-endian
constexpr uint32_t kDeckStateVersion = 1;
constexpr int kDeckStateDecks = 4;

// DeckState::valid bits: set only while the field was read successfully.
enum : uint32_t {
  kDsValidPosition = 1u << 0,
  kDsValidBpm = 1u << 1,
  kDsValidPitch = 1u << 2,
  kDsValidContentId = 1u << 3,
  kDsValidPlaying = 1u << 4,
  kDsValidFader = 1u << 5,
  kDsValidTrim = 1u << 6,
  kDsValidEqHi = 1u << 7,
  kDsValidEqMid = 1u << 8,
  kDsValidEqLow = 1u << 9,
  kDsValidCfx = 1u << 10,
  kDsValidStems = 1u << 11,
};
// DeckStateBlock::validGlobal bits
enum : uint32_t { kDsValidCrossfader = 1u << 0 };

#pragma pack(push, 8)
struct DeckState {        // one deck
  double positionSec;     // playhead, seconds
  double bpm;             // current tempo (after pitch)
  double pitchPercent;    // tempo slider, percent
  uint32_t contentId;     // djmdContent.ID of the loaded track, 0 = none/unknown
  uint32_t playing;       // 1 = audio running (0 paused or played to the end)
  float fader, trim, eqHi, eqMid, eqLow, cfx;  // 0..1 as rekordbox stores them
  float stems[4];         // StemMixer's levels VOCAL, INST, BASS, DRUMS, 0..1 (128/255 = unity)
  uint32_t valid;         // kDsValid* bits
};
struct DeckStateBlock {
  uint32_t magic;         // kDeckStateMagic
  uint32_t version;       // kDeckStateVersion
#ifdef _WIN32
  volatile long seq;      // seqlock, see above (long: Interlocked*)
#else
  volatile int32_t seq;   // same 4 bytes (long is 8 on macOS)
#endif
  uint32_t deckCount;     // decks in the current layout (2 or 4)
  float crossfader;       // 0..1
  uint32_t validGlobal;   // kDsValidCrossfader
  DeckState deck[kDeckStateDecks];
};
#pragma pack(pop)

static_assert(sizeof(DeckState) == 80, "DeckState layout");
static_assert(sizeof(DeckStateBlock) == 344, "DeckStateBlock layout");  // kDeckStateBlockSize
static_assert(sizeof(DeckStateBlock) <= kDeckStateMappingSize, "fits the mapping");
