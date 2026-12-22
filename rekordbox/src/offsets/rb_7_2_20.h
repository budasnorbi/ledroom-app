// Offsets for rekordbox 7.2.20 (rekordbox.exe, x64). All values are RVAs
// relative to the image base. Recovered by static analysis (see README.md);
// verify with: py tools/check_offsets.py --table 7.2.20
// The fields StemMixer uses are listed once in src/offsets.h (RB_FIELDS); every
// version header must define all of them (kAbsent = not ported for this build).
#pragma once
#include "common.h"

namespace v7_2_20 {

// Build identity, compared with the PE header of the running exe at load
// (pefile: TimeDateStamp 0x6afc1795, SizeOfImage 0x66aa000, FileVersion 7.2.20.0).
constexpr char kVersionName[] = "7.2.20";
constexpr uint32_t kBuildStamp = 0x6afc1795;
constexpr uint32_t kImageSize = 0x66aa000;

namespace rb {

// Creates one deck player (DjPlayerUnit) and appends its player interface
// to the owning audio graph's player array.  void* (__fastcall*)(void* graph, void* cfg)
constexpr uint32_t kRvaCreateDeckPlayer = 0x2da4840;
constexpr uint8_t kCreateDeckPlayerPrologue[] = {
    0x48, 0x89, 0x5c, 0x24, 0x10,              // mov [rsp+10h], rbx
    0x55, 0x56, 0x57,                          // push rbp / rsi / rdi
    0x41, 0x56, 0x41, 0x57,                    // push r14 / r15
    0x48, 0x81, 0xec, 0xd0, 0x00, 0x00, 0x00,  // sub rsp, 0D0h
};

// juce::Array<IPlayer*> inside the audio graph object: {T** data; int alloc; int used;}
// The factory wraps DjPlayerUnit+0x158 through DjPlayerConfig vtable slot 1
// (0x2d9fcd0, always returns a new DjPlayerStreamingEventSender) and appends the
// sender here. graph+0x510 holds a 0x378-byte per-deck controller the DLL ignores.
constexpr uint32_t kGraphPlayersData = 0x430;
constexpr uint32_t kGraphPlayersCount = 0x43c;

// The graph array holds DjPlayerStreamingEventSender decorators (primary vtable,
// COL offset 0, 101 slots) that forward every IPlayer call to the wrapped player
// stored at +0x50 (iso slot: mov rcx,[rcx+50h]; jmp [rax+298h]).
constexpr uint32_t kRvaStreamingSenderVtbl = 0x58ace58;
constexpr uint32_t kSenderInner = 0x50;

// Player interface (DjPlayerUnit + 0x158) vtable and the slots we use.
constexpr uint32_t kRvaPlayerIfaceVtbl = 0x58aef38;
constexpr int kSlotSetPartMute = 82;  // void (IPlayer*, PART, bool)
constexpr int kSlotSetPartIso = 83;   // void (IPlayer*, PART, double 0..1)
constexpr uint32_t kRvaSetPartMute = 0x2eeda40;
constexpr uint32_t kRvaSetPartIso = 0x2eeda20;
constexpr uint8_t kSetPartIsoBytes[] = {0x48, 0x8b, 0x89, 0x00, 0x01, 0x00, 0x00, 0x48, 0x85, 0xc9, 0x0f, 0x85};

// IPlayer -> StretchablePlayerCore* at +0x100; core -> multi-part audio source
// at +0x2c8 (both shifted by +0x8/+0x10 versus 7.2.14; the source keeps its
// parts array at +0xe8 with the count at +0xf4 and the per-part gain float at +4).
constexpr uint32_t kIfaceCore = 0x100;
constexpr uint32_t kCoreSource = 0x2c8;

// IPlayer -> rbxfrm::DjSyncMasterBehavior* (playhead position behavior) at
// +0x168. IPlayer vtable slot 37 forwards into it (0x2ef05b4: mov rcx, qword
// ptr [rcx + 0x168], then call 0x2f4f720 in the behavior's method cluster).
// Live: *(IPlayer + 0x168) carries vtable RVA 0x58b4810, RTTI
// .?AVDjSyncMasterBehavior@rbxfrm@@.
constexpr uint32_t kIfacePositionObj = 0x168;
// The behavior's per-tick update (vtable 0x58b4810 slot 4, 0x2f4e770) stores
// the playhead: 0x2f4ec5c: mov qword ptr [rdi + 0x130], rax keeps the int64
// sample position (live: 4601955 -> 4692271 over 2.012 s while playing,
// frozen on pause).
constexpr uint32_t kPositionSamples = 0x130;
// Seconds follow in the same update: xmm1 = samples / sample rate, the
// divisor being the audio source's rate (mov rax, [rdi + 0x70]; vcvtsi2sd
// xmm0, [rax + 0x1f0]), then 0x2f4ec80: vmovsd qword ptr [rdi + 0x138], xmm1
// (live: 104.352721 -> 106.400703 over 2.012 s, frozen on pause, exactly
// samples / 44100 for the 44.1 kHz test file).
constexpr uint32_t kPositionSeconds = 0x138;
// Same behavior: current playing BPM (double) at +0x120, the beat-grid BPM
// scaled by (1 + tempo ratio + ephemeral nudge). The per-tick update builds
// the factor first (0x2f4e86e: vmovsd xmm6, qword ptr [rip + 0x297a852] =
// 1.0 at RVA 0x58c90c8):
// 0x2f4e89e: vmovss xmm0, dword ptr [rdi + 0x1a8] / 0x2f4e8a6: vcvtss2sd
// xmm0, xmm0, xmm0 / 0x2f4e8aa: vaddsd xmm6, xmm0, xmm6, then
// 0x2f4e8d5: vmovss xmm0, dword ptr [rcx + 0xf0] (nudge addend) /
// 0x2f4e8e1: vaddsd xmm7, xmm0, xmm6, and stores
// 0x2f4e8f8: vmulsd xmm1, xmm0, xmm7 (xmm0 = grid BPM from the
// call [rax + 0x60]) / 0x2f4e8fc: vmovsd qword ptr [rdi + 0x120], xmm1.
// Recomputed after the loop-range check (0x2f4ea1b: vmulsd xmm1, xmm0, qword
// ptr [rdi + 0x120] / 0x2f4ea58: vmovsd qword ptr [rdi + 0x120], xmm1) and
// cleared with no track (0x2f4ebfe: mov qword ptr [rdi + 0x120], rbp, rbp=0).
// Live: 0.0 on the empty decks 3/4; deck 1 142.989990 stopped at the cue,
// 142.942228/143.027414 alternating while playing, against
// 60 * d(beat position +0x148) / d(kPositionSeconds) = 142.964 over 3.80 s;
// deck 2 after SYNC 143.027411 = 140.023337 * (1 + 0.021454), the master
// (deck 1) value.
constexpr uint32_t kBehaviorBpm = 0x120;
// Same behavior: the tempo-slider position as a ratio (float) at +0x1a8,
// slider percent / 100 (rekordbox's range is +/-8 %, so +/-0.08). The
// per-tick update copies it out of the tempo control behind the object at
// +0xc0: 0x2f4e806: mov rdx, qword ptr [rdi + 0xc0] / 0x2f4e80d: mov rax,
// qword ptr [rdx] / 0x2f4e810: mov ecx, dword ptr [rax + 0xec] /
// 0x2f4e816: mov dword ptr [rdi + 0x1a8], ecx. It is what the BPM at +0x120
// is scaled by (1 + ratio above), and the same factor times the per-beat
// tempo the update measures (call [rax + 0x30]) is kept as a float at
// +0x1a0 (0x2f4e8bf: vmulss xmm1, xmm0, dword ptr [rax] / 0x2f4e8c3:
// vmovss dword ptr [rdi + 0x1a0], xmm1). The jog/platter nudge is *not*
// here: it is a float at *(*(beh + 0xc0)) + 0xf0, read straight into the
// BPM factor (0x2f4e8d5: vmovss xmm0, dword ptr [rcx + 0xf0]).
// Live: -0.000000 on both loaded decks at rest; deck 2 +0.021454 after its
// SYNC button (= +2.1454 %), oscillating +0.020846/+0.021454/+0.022050
// while it fine-locks to the master deck.
constexpr uint32_t kBehaviorTempoRatio = 0x1a8;
// Audio actually running (byte), written by the same per-block update right
// after the position: 0x2f4ed2a: call 0x14112d280 (a transport-state query,
// r8b = 1) / 0x2f4ed2f: mov byte ptr [rdi + 0x190], al. Unlike the play
// button (kPlayerStatePlaying) it drops to 0 when the track has played to its
// end. Live (mem.py, deck 1 via the replay pipe): 1 playing, 0 after pause,
// together with the play button; ledroom-app's reader reads the same field
// (7.2.14/7.2.19) and saw it clear at the track's end while +0x160 stays on.
constexpr uint32_t kBehaviorAudioRunning = 0x190;

// IPlayer -> rbxfrm::DjPlayerState* at +0x120 (transport state object).
// Static: 0x2ef06d4: mov r8, qword ptr [rcx + 0x120] loads it and 0x2ef070e:
// mov rax, qword ptr [r8 + 0x20] reads the AudioPlayerState source member at
// +0x20. Live: *(IPlayer + 0x120) carries vtable RVA 0x58acc60, RTTI
// .?AVDjPlayerState@rbxfrm@@ (rb.vt_owner), on every deck.
constexpr uint32_t kIfacePlayerState = 0x120;
// AudioPlayerState base: byte playing flag at +0x10 (siblings loop +0x12,
// position int +0x14, source ptr +0x20). Readers: 0x1132732: cmp byte ptr
// [rcx + 0x10], 0 gates the position/loop check, 0x11327a6: cmp byte ptr
// [rcx + 0x10], 0 and the DjPlayerState override 0x2ed091e: cmp byte ptr
// [rcx + 0x10], 0. Cleared on stop/reset (0x2dc56a1: mov byte ptr
// [rcx + 0x10], bl with bl=0) and in the base ctor (0x2dc576c: mov byte ptr
// [rcx + 0x10], 0). Live: 1 while deck 1 plays, 0 paused/stopped, 0 on
// empty decks (5 play/pause toggles + Cue).
constexpr uint32_t kPlayerStatePlaying = 0x10;
// DjPlayerState -> djplay::UiPlayer interface at +0x30 (0 while the deck has
// no loaded track). The pointer targets the UiPlayer base sub-object at
// UiPlayer + 0x3f0 (COL offset 1008 of vtable RVA 0x3e912c8), whose deleting
// dtor thunk adjusts back: 0x26098d0: sub rcx, 0x3f0. UiPlayer ctor:
// 0x25e8e92: lea rax, [rip + 0x18a842f] (0x3e912c8) and 0x25e8e99: mov qword
// ptr [r14 + 0x3f0], rax. Live/recording: *(DjPlayerState + 0x30) carries
// vtable RVA 0x3e912c8, RTTI .?AVUiPlayer@djplay@@ (rb.vt_owner), on the
// loaded deck; 0 on every unloaded deck (memdump, all 3 recordings).
constexpr uint32_t kPlayerStateUiPlayer = 0x30;
// The kPlayerStateUiPlayer sub-object holds a juce::String file path at its
// +0x130 (complete UiPlayer +0x520; the text pointer is the String's first
// field). Ctor: 0x25e8f93: lea rcx, [r14 + 0x520] and 0x25e8f9d: call
// 0x2b56b90 (String copy ctor). UiPlayer::loadSongFile (located via the RTTI
// local class GainInfo inside loadSongFile; its vtable 0x3e9b4b0 is
// referenced only from 0x2635bf8 in 0x26355f0-0x263673b) writes the path:
// 0x2635872: lea rcx, [rdi + 0x520] with 0x263587c: call 0x2b56a00
// (String::operator=), then checks its extension against "dat"/"xml":
// 0x263608f: lea rcx, [rdi + 0x520] and 0x2636122: lea rdx, [rdi + 0x520].
// Recording: the loaded deck's text is
// D:/Songs/songs/Warmup/Marianela (Que Pasa) (Intro Clean)-5A-124.mp3;
// unloaded decks point at the exe's static empty string (RVA 0x5ed4a08).
constexpr uint32_t kUiPlayerPath = 0x130;
// u32 library content ID (djmdContent.ID) of the loaded track at the
// kPlayerStateUiPlayer sub-object's +0x170 (complete UiPlayer +0x560 - 0x3f0).
// The UiPlayer load handler 0x2639d00 (one caller; macOS: UiPlayer::eventLoadFile,
// same sequence at its +0x580) copies the SongInfo id there and into the
// PlayHistoryManager: 0x263a13e: mov rdx, qword ptr [rdi + 0x4d0] /
// 0x263a14e: mov eax, dword ptr [rdx + 8] / 0x263a151: mov dword ptr [rdi + 0x560], eax /
// 0x263a157: mov rcx, qword ptr [rdi + 0x5c8] / 0x263a161: mov dword ptr [rcx + 0x2c], eax.
// The unload path 0x262fa90 (28 callers) clears it: 0x262fac1: xor esi, esi ...
// 0x26302ef: mov dword ptr [rdi + 0x560], esi; no other store to +0x560 in UiPlayer.
// Not the PlayHistoryManager copy (+0x5c8 -> +0x2c, read until 2026-11-29): the
// manager's slot-1 method zeroes it once the track has played for the history
// time (0x263fe8c: mov qword ptr [rbx + 0x2c], rax); live, deck 1's id went
// invalid 60 s into playback.
constexpr uint32_t kUiPlayerContentId = 0x170;

// Lazy-constructed settings facade (rekordbox3.settings): the accessor does
// operator new (0x18) + ctor 0x1ef7e90 and xchg's the pointer into this global.
// The facade holds a juce::PropertySet* at +0x10 (7.2.14: +0x8); its
// StringPairArray keeps keys (juce::StringArray) at +0x08 (data, count at +0x14)
// and values (juce::StringArray, i.e. char* per entry) at +0x18; see
// PropertySet::getIntValue at 0x2a89cf0.
constexpr uint32_t kRvaSettingsInstance = 0x61ee8e0;
constexpr uint32_t kSettingsPropertySet = 0x10;
constexpr uint32_t kPropKeysData = 0x08, kPropKeysCount = 0x14, kPropValuesData = 0x18;
// "DjLayout" bit flags: 0x2 = 2 decks, 0x4 = 4 decks, 0x10 horizontal,
// 0x100 vertical, 0x1000 browse. It changes live when the layout is switched.
constexpr char kDjLayoutKey[] = "DjLayout";
constexpr char kEnable4StemsKey[] = "Enable4Stems";  // "0" = VOCAL/INST/DRUMS, "1" = + BASS

}  // namespace rb

// JUCE 8.0.8 juce::Component layout as compiled into rekordbox 7.2.20 ("JUCE v8.0.8", same as 7.2.19).
// Unchanged from 7.0.9 up to the child array (getBoundsInParent: bounds +0x38,
// affine transform +0x50); everything after it moved +0x10 (flags 0xd8 -> 0xe8),
// and the vtable grew by 4 slots (resized 35 -> 39).
namespace juce_layout {
constexpr int kPeerFromHwnd = 8;      // GetWindowLongPtr(hwnd, 8) -> HWNDComponentPeer*
constexpr uint32_t kPeerComponent = 0x8;
constexpr uint32_t kName = 0x08;      // juce::String (char* to UTF-8 text)
constexpr uint32_t kBounds = 0x38;    // Rectangle<int> relative to parent
constexpr uint32_t kChildren = 0x58;  // Array<Component*>: data
constexpr uint32_t kChildCount = 0x64;
constexpr uint32_t kFlags = 0xe8;     // ComponentFlags; bit 1 = visible (815x "test byte [r+0E8h],2")
constexpr uint32_t kVisibleBit = 0x2;
}  // namespace juce_layout

namespace rb {
// The per-channel STEM ISO knob block in the mixer, named "PartIsoControlComp<deck>".
// Its parent is the channel's MixerControlComp (TRIM/HIGH/MID/LOW knobs + CUE button).
constexpr char kPartIsoCompPrefix[] = "PartIsoControlComp";
constexpr int kCueButtonH = 18;       // CUE button at the bottom of MixerControlComp
constexpr int kKnobPitch = 33;        // TRIM/HIGH/MID/LOW rows are 33 px apart, knobs 24x24
constexpr int kKnobSize = 24;

// Making room for the stem knobs (2-deck horizontal layout, DjLayout 18):
// PlayerPanelL::resized picks the gap between the two decks with
// "mov ecx, 0x70" (112 px), in the layout-0x12 case behind "test bl, bl".
// bl is a feature flag read through a settings singleton (global
// 0x5FE0EA0, member +0x500); when it is false the gap is 3 px, the hook's
// gap check below fails and the strips simply stay hidden. The immediate is
// widened by 2 * kStemColumnW, and a hook on MixerControlPanel::resized
// hands the mixer its original 112 px, centred, so a free column remains
// on each side of the mixer.
constexpr uint32_t kRvaMixerGapImm = 0x19873d2;  // B9 70 00 00 00
constexpr int kMixerGap2Deck = 0x70;
constexpr int kStemColumnW = 40;
constexpr uint32_t kRvaMixerPanelVtbl = 0x3aa80f8;  // MixerControlPanel
constexpr int kSlotResized = 39;   // juce::Component::resized (was 35 in 7.2.14)
constexpr uint32_t kRvaMixerPanelResized = 0x18f65c0;
constexpr uint32_t kRvaIatMidiInOpen = 0x35c8e10;  // rekordbox.exe import slot of winmm!midiInOpen
// Import slots of winmm!midiOutOpen / midiOutShortMsg (pad LED feedback to the controller);
// installed only after the slot is seen to hold the live winmm export, like midiInOpen.
constexpr uint32_t kRvaIatMidiOutOpen = 0x35c8df8;
constexpr uint32_t kRvaIatMidiOutShortMsg = 0x35c8da8;
constexpr uint32_t kRvaIatMidiOutClose = 0x35c8d90;  // forget the handle when rekordbox closes it
constexpr uint32_t kMixerBoxRect = 0x390;   // Rectangle<int> of the mixer box, relative to the panel
constexpr uint32_t kMixerDeckRects = 0x2b0;  // Array<Rectangle<int>> deck areas: data, +0xc count

// Mixer widget value fields (memory recording, plan 2026-11-27 R2). Each mixer
// widget keeps its on-screen value as a double in [0,1] (MIN 0, MID 0.5, MAX 1).
// Owner proven twice over: the recording's roots.json holds an object whose
// recorded vtable is the class's RTTI vtable at exactly (address - offset), in
// both recorded processes, and the class's own constructor initialises the field.
// EqControlComp: one per deck under MIXERCONTROLPANEL; the three EQ knobs are
// three adjacent doubles, all centred by its constructor (0x18eb300):
//   0x18eb341: mov rsi, rcx                     (rsi = this)
//   0x18ebc96: movabs rax, 0x3fe0000000000000   (double 0.5)
//   0x18ebca0: mov qword ptr [rsi + 0x270], rax (HI)
constexpr uint32_t kRvaEqControlCompVtbl = 0x3aa6fb0;  // rb.vt_owner: .?AVEqControlComp@@
constexpr uint32_t kEqHiValue = 0x270;  // double 0..1, ctor default 0.5
//   0x18ebca7: mov qword ptr [rsi + 0x278], rax (MID)
constexpr uint32_t kEqMidValue = 0x278;  // double 0..1, ctor default 0.5
//   0x18ebcae: mov qword ptr [rsi + 0x280], rax (LOW)
constexpr uint32_t kEqLowValue = 0x280;  // double 0..1, ctor default 0.5

// MixerControlComp: one per mixer channel column (parent of the EqControlComp
// block and the PartIsoControlComp knobs above); its own value field is that
// channel's TRIM knob. Constructor (0x18ece20):
//   0x18ece56: mov rdi, rcx                     (rdi = this)
//   0x18ecf86: movabs rax, 0x3fe0000000000000   (double 0.5)
//   0x18ecf90: mov qword ptr [rdi + 0x260], rax (TRIM; the +0x268 twin never moves)
constexpr uint32_t kRvaMixerControlCompVtbl = 0x3aa7240;  // rb.vt_owner: .?AVMixerControlComp@@
constexpr uint32_t kTrimValue = 0x260;  // double 0..1, ctor default 0.5

// CFX knobs. The COLOR FX panel (CFXPanel, 'cfxUnit' in the JUCE tree) owns the
// one RbxCfxControlBehavior that keeps every channel's knob. CFXPanel ctor
// 0x1756640 (one caller) stores its vtable, then creates the behavior and keeps
// it at +0x168:
//   0x175668c: lea rax, [rip + 0x22d80dd] -> 0x3a2e770
//   0x1756693: mov qword ptr [rsi], rax
//   0x175676d: call 0x141733020                       (behavior ctor, 0x178 bytes)
//   0x175677e: mov qword ptr [rsi + 0x168], rax
constexpr uint32_t kRvaCfxPanelVtbl = 0x3a2e770;  // rb.vt_owner: .?AVCFXPanel@effectGui@@
constexpr uint32_t kCfxPanelBehavior = 0x168;
// Behavior ctor 0x1733020 stores its vtable and centres the knobs, one float
// per channel (0xd8 .. 0xe8):
//   0x1733035: mov rsi, rcx                            (rsi = this)
//   0x173304c: lea rax, [rip + 0x22f0185] -> 0x3a231d8
//   0x1733053: mov qword ptr [rsi], rax
//   0x17332a9: mov dword ptr [rsi + 0xd8], 0x3f000000  (float 0.5, channel 1)
//   0x17332b3: mov dword ptr [rsi + 0xdc], 0x3f000000  (float 0.5, channel 2)
// and reads them as an array (vtable slot 1, 0x1735850):
//   0x1735b38: vmovss xmm0, dword ptr [rdi + r14*4 + 0xd8]
// Live (mem.py, CFXPanel found by jtree.py; DDJ-FLX4 CFXParameterCH1/CH2 sent
// through the replay pipe): CH1 0.2 -> +0xd8 = 0.2, CH2 0.9 -> +0xdc = 0.9,
// both 0.5 again after centring; *(panel + 0x168) carries vtable 0x3a231d8.
constexpr uint32_t kRvaCfxControlBehaviorVtbl = 0x3a231d8;  // rb.vt_owner: .?AVRbxCfxControlBehavior@effectGui@@
constexpr uint32_t kCfxValues = 0xd8;  // float[channel] 0..1, 0.5 = centre

// CrossFaderComp: the crossfader (a single instance in the mixer). Its
// constructor (0x18f0740) stores the vtable and centres the value:
//   0x18f0768: mov r12, rcx                           (r12 = this)
//   0x18f07d4: lea rax, [rip + 0x21b72d5] -> 0x3aa7ab0
//   0x18f07db: mov qword ptr [r12], rax
//   0x18f08c8: movabs rax, 0x3fe0000000000000         (double 0.5)
//   0x18f08d2: mov qword ptr [r12 + 0x2d8], rax
constexpr uint32_t kRvaCrossFaderCompVtbl = 0x3aa7ab0;  // rb.vt_owner: .?AVCrossFaderComp@@
constexpr uint32_t kCrossfaderValue = 0x2d8;  // double 0..1, ctor default 0.5

// ChannelFaderComp: a channel line fader (six of them in the mixer). Its
// constructor (0x18ef490) stores the vtable and zeroes the value:
//   0x18ef4b2: mov rdi, rcx                           (rdi = this)
//   0x18ef4b5: xor r14d, r14d                         (r14 = 0 for good)
//   0x18ef52f: lea rcx, [rip + 0x21b8102] -> 0x3aa7638
//   0x18ef536: mov qword ptr [rdi], rcx
//   0x18ef590: mov qword ptr [rdi + 0x238], r14
// Only the replay recording pins this field: the manual run's MID holds drift,
// so they fail the constant-within-hold filter. The audio-side SmartFader
// candidate is rejected - its two decks are +0x58 and +0x60, which is heap
// adjacency, not a class layout.
constexpr uint32_t kRvaChannelFaderCompVtbl = 0x3aa7638;  // rb.vt_owner: .?AVChannelFaderComp@@
constexpr uint32_t kChannelFaderValue = 0x238;  // double 0..1, ctor default 0.0

// STEM ISO value v in [0,1] maps to gainTable[round(v*255)];
// 0 -> silence, 128/255 -> 1.0 (0 dB), 1 -> ~1.995 (+6 dB).
constexpr int kIsoSteps = 255;
constexpr int kIsoUnity = 128;
// The table the setter uses (iso core 0x30d6c90: vmulsd 255.0, round, lea, vmovss
// [rax+r8*4]); an identical copy at 0x57ec590 serves other code.
constexpr uint32_t kRvaIsoGainTable = 0x5818570;  // float[256]

// ---- STEM waveform ("STEM Waveform Display" = Enable)
// The scrolling (zoomed) waveform is computed from PCM by the WaveDataZoom
// worker (0x264bff0, r13 = its inner object). With a non-empty "hidden parts"
// list it reads every visible stem part separately (part index = PART + 1,
// stereo float frames of 16 bytes) and sums them before building the waveform;
// with an empty list it reads the full mix instead. Stub contract at both sites
// (verified for 7.2.19 and 7.2.20): edi = 1-based part index, ebp = start, ebx = count,
// r13 = inner, 5th argument of the part read at [rsp+20h].
constexpr uint32_t kRvaZoomStemGate = 0x264c60b;  // cmp dword [rdi+0Ch],0 / je full_mix
constexpr uint8_t kZoomStemGateBytes[] = {0x83, 0x7f, 0x0c, 0x00, 0x0f, 0x84, 0xaa, 0x01, 0x00, 0x00};
constexpr uint32_t kRvaZoomFullMixPath = 0x264c7bf;
constexpr uint32_t kRvaZoomPartRead = 0x264c6ed;  // call [rax+30h] (read part PCM) / cmp eax,ebp
constexpr uint8_t kZoomPartReadBytes[] = {0xff, 0x50, 0x30, 0x3b, 0xc5};
constexpr uint32_t kZoomInnerState = 0x6d8;  // inner -> deck player state (= *(IPlayer + kIfaceState))
// 7.2.14: 0xf8. The IPlayer sub-object grew by 0x10 (core 0xf0 -> 0x100); the
// iface methods load [this+0x108] and never [this+0xf8], re-checked for 7.2.20
// (iface vtable slot 9 opens with a load of [rcx+108h] while rcx is still
// this). Confirm live (STEM waveform).
constexpr uint32_t kIfaceState = 0x108;
// WidgetWaveView (one per zoomed waveform) and how to make it redraw. Fields
// behind its juce::Component base moved +0x10 with JUCE 8 (7.2.14 values in
// parentheses where they differ). Re-checked for 7.2.20 (still JUCE 8.0.8):
// every offset below appears at a plausible use site in the widget's own
// functions, e.g. the flags setter at 0x1a9f7f0 toggles bit 0 of [w + 0x7f0]
// under the SpinLock at [w + 0x8d0] and tail-calls slot 5 of the updater
// sub-object at w + 0x758 (jmp [rax + 28h]).
constexpr uint32_t kRvaWaveWidgetCompVtbl = 0x3b39f08;  // vtable of its juce::Component base (COL offset 0x648)
constexpr uint32_t kWaveWidgetComp = 0x648;              // offset of that base in the object
constexpr uint32_t kWidgetWaveData = 0x898;      // WaveData* (WaveDataZoom for zoomed views) (0x888)
constexpr uint32_t kRvaWaveDataZoomVtbl = 0x3a122a0;
constexpr uint32_t kWaveDataZoomInner = 0x38;
constexpr uint32_t kWidgetFlags = 0x7f0;         // bit 0 = STEM waveform shown, 0x20 << PART = part visible (0x7e0)
constexpr uint32_t kWidgetLock = 0x8d0;          // juce::SpinLock (0x8c0)
constexpr uint32_t kWidgetUpdater = 0x758;       // base sub-object whose vtable slot 5 schedules the repaint (0x748)
constexpr uint32_t kWidgetTextureSlots = 0x9d8;  // std::map<int, Slot*>; a tile is uploaded when slot +0x50 differs (0x9c8)
constexpr uint32_t kTextureSlotWidth = 0x50;
// Visible tile range, as the painter computes it:
// f([w+kWidgetViewPos], [w+kWidgetViewLength], [w+kWidgetViewWidth], tileWidth = [w+kWidgetTileWidth], int out[2], false)
constexpr uint32_t kRvaVisibleTiles = 0x1aa30b0;
constexpr uint32_t kWidgetViewPos = 0x808, kWidgetViewLength = 0x820, kWidgetViewWidth = 0x80c;  // (0x7f8, 0x810, 0x7fc)
constexpr uint32_t kWidgetTileWidth = 0x854;  // (0x844)
constexpr uint32_t kWidgetImage = 0x8c8, kWidgetImage2 = 0x8c0;  // rendered images (0x8b8, 0x8b0)
// Image: ref count at +0x220, tile map std::map<int, Tile*> at +0x280 guarded by
// a SpinLock at +0x27c, tile render parameters at +0x234..+0x277 (all -0x20 vs
// 7.2.14; see the tile job at 0x1abedb0, re-confirmed for 7.2.20).
constexpr uint32_t kImgRef = 0x220, kImgTileLock = 0x27c, kImgTiles = 0x280;
constexpr uint32_t kImgInitData = 0x240, kImgInitSource = 0x248;  // TileInit pointer args
constexpr uint32_t kImgInitArgs = 0x250;    // TileInit int args x4
constexpr uint32_t kImgRenderArg = 0x234;   // TileRender first int arg
constexpr uint32_t kImgRenderArgs = 0x260;  // TileRender int args x3
constexpr uint32_t kImgColor = 0x26c;       // TileRender colour, 12 bytes passed by pointer
constexpr uint32_t kRvaOperatorNew = 0x28de858;
constexpr uint32_t kTileSize = 0xd78, kTileRef = 0x8;
constexpr uint32_t kRvaTileCtor = 0x26581f0;    // (tile, true)
constexpr uint32_t kRvaTileInit = 0x264e650;    // (tile, data, source, int x4)
constexpr uint32_t kRvaTileRender = 0x2658570;  // (tile, index, ...) < 0 = failed
// Stem parts of the zoom worker: container at inner + 0x6e8; part count =
// StemCount(StemMode()); PartsReady(container, PART + 1, start, count).
constexpr uint32_t kZoomStemContainer = 0x6e8;
constexpr uint32_t kZoomHiddenCount = 0x6cc;  // count of the hidden-parts list the cached waveform was computed with
constexpr uint32_t kRvaStemMode = 0x2dab680, kRvaStemCount = 0x2dab600, kRvaStemPartReady = 0x2dbafc0;
constexpr uint32_t kRvaSpinLockEnter = 0x2b30490;
constexpr char kStemWaveformKey[] = "StemWaveformDisplay";

// ---- Import (File > Import > Import Folder, case in the command handler at 0x1824840:
// AppSettings -> LibraryProtected -> FileChooser -> Importer -> ImportPaths)
constexpr uint32_t kRvaImporter = 0x1408500;     // returns the importer
constexpr uint32_t kRvaImportPaths = 0x1fbf8f0;  // int (importer, const juce::StringArray&, 0, false, false)
constexpr uint32_t kRvaAppSettings = 0x1e4a8b0;  // lazy app-settings singleton (not the rekordbox3.settings facade)
constexpr uint32_t kRvaLibraryProtected = 0x1e60570;  // bool (settings): import is refused while on
constexpr uint32_t kRvaStringFromWide = 0x2b3cec0;    // juce::String::String(const wchar_t*)
constexpr uint32_t kRvaStringDtor = 0x2b3d170;
// Main database (master.db) queries, as the playlist helpers at 0x2148800 run them:
// int DbQuery(&db, const juce::String& sql, juce::var* rows) -> 0 = ok; rows[i]["Column"].
constexpr uint32_t kRvaMainDb = 0x5ec1988;
constexpr uint32_t kRvaDbQuery = 0x1ee6710;
constexpr uint32_t kRvaVarInit = 0x2b2b3a0, kRvaVarDtor = 0x2b2b380, kRvaVarCount = 0x2b2a2e0;
constexpr uint32_t kRvaVarIndex = 0x2b2a280, kRvaVarProperty = 0x2b2a460, kRvaVarToString = 0x2b2ad50;


// ---- Update manager ("Upmgr rekordbox.exe", the separate JUCE app "rekordbox
// update manager x64" that shows the new-version window).
// Launcher: void (const juce::String& args). It builds <exe folder> + the global
// String 0x61e89c0, which the static init 0xbca830 fills from the UTF-16 text
// "Upmgr rekordbox.exe" (0xbca834: lea rdx, [rip + 0x31190a5] -> 0x3ce38e0,
// 0xbca842: call 0x2b3cec0 = kRvaStringFromWide), and starts it with args:
// 0x1ecc3ad: lea rdx, [rip + 0x431c60c] -> 0x61e89c0. Two callers
// (rb.call_refs): 0x18ad7cc with "-u" and 0x1acff98 with "-ua".
constexpr uint32_t kRvaUpdaterLaunch = 0x1ecc380;  // 48 89 5C 24 08 57 48 83 EC 30 48 8B F9
// The automatic check at startup (in 0x1acfbb0):
// 0x1acff81: lea rdx, [rip + 0x206ec2c] -> 0x3b3ebb4 "-ua"
// 0x1acff8d: call 0x2b3cf00 (String from UTF-8) / 0x1acff98: call 0x1ecc380
// InstallUpdateBlock NOPs this call ([Update] BlockAutoCheck=1).
constexpr uint32_t kRvaUpdaterAutoCall = 0x1acff98;

// 1 ms echo (InstallEchoMs): effectGui::FxBeatParameter::beatDown(this, double bpm), a leaf
// (no .pdata; int3 padding before it). Found by its code, unique in .text: flags at +0x00
// (bit 0 = has a ms mode, bit 16 = reversed list: bt edi, 0x10), ms mode on at +0x04, step
// index at +0x28, step count at +0x14 (the nums Array's size):
//   0x1787a60: push rdi / mov edi, dword ptr [rcx] / ... / cmp dword ptr [rcx + 4], r8d /
//   mov eax, dword ptr [rcx + 0x28] / lea rsi, [rcx + 0x14] / bt edi, 0x10
// The same layout as the macOS FxBeatParameter (ms at +0x2c, its floor / ceiling at +0x30 /
// +0x34, juce::String name at +0x38; 7.2.20 getText 0x1787530 / getTimeMsec 0x1787860 /
// create 0x1787fe0). ECHO's entry in createInstances: "echo", ms 10..4000 (0xa / 0xfa0).
constexpr uint32_t kRvaFxBeatDown = 0x1787a60;
constexpr uint8_t kFxBeatDownBytes[] = {0x40, 0x57, 0x8b, 0x39, 0x48, 0x8b, 0xd1, 0xc5, 0xf8, 0x28, 0xe1, 0x85, 0xff, 0x0f, 0x84, 0xa9, 0x01, 0x00, 0x00, 0xc5, 0xfb, 0x10, 0x2d, 0x3d, 0x1c, 0x14, 0x04, 0x45, 0x33, 0xc0, 0x48, 0x89, 0x74, 0x24, 0x20, 0x48, 0x89, 0x5c, 0x24, 0x10, 0x44, 0x39, 0x41, 0x04, 0x75, 0x2c, 0x8b, 0x41, 0x28, 0x48, 0x8d, 0x71, 0x14, 0x0f, 0xba, 0xe7, 0x10};
// Its four calls (e8 rel32), patched to HookBeatDown; second clue = the caller:
//   0x179558b: in 0x17953d0, RbxMultiFxUnitPanel vtable slot 1 (COL offset 240: its button click)
//   0x17981db: in 0x1798150, RbxMultiFxUnitPanel::beatDown(int) (3 direct callers, like single's)
//   0x17a425a: in 0x17a4100, RbxSingleFxUnitPanel vtable slot 1 (COL offset 240: its button click)
//   0x17a76cc: in 0x17a7640, RbxSingleFxUnitPanel::beatDown() (3 direct callers)
constexpr uint32_t kRvaFxBeatDownCallMultiClick = 0x179558b;
constexpr uint32_t kRvaFxBeatDownCallMulti = 0x17981db;
constexpr uint32_t kRvaFxBeatDownCallSingleClick = 0x17a425a;
constexpr uint32_t kRvaFxBeatDownCallSingle = 0x17a76cc;

}  // namespace rb

}  // namespace v7_2_20
