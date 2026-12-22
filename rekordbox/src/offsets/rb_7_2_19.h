// Offsets for rekordbox 7.2.19 (rekordbox.exe, x64). All values are RVAs
// relative to the image base. Recovered by static analysis (see README.md);
// verify with: py tools/check_offsets.py --table 7.2.19
// Values as last pinned on main (503233b, the 7.2.19 port), plus the fields
// added for 7.2.20, ported back at the end of the rb namespace.
#pragma once
#include "common.h"

namespace v7_2_19 {

// Build identity, compared with the PE header of the running exe at load
// (pefile: TimeDateStamp 0x6a97b2e4, SizeOfImage 0x6573000, FileVersion 7.2.19.0).
constexpr char kVersionName[] = "7.2.19";
constexpr uint32_t kBuildStamp = 0x6a97b2e4;
constexpr uint32_t kImageSize = 0x6573000;

namespace rb {

// Creates one deck player (DjPlayerUnit) and appends its player interface
// to the owning audio graph's player array.  void* (__fastcall*)(void* graph, void* cfg)
constexpr uint32_t kRvaCreateDeckPlayer = 0x2cd6020;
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
constexpr uint32_t kRvaStreamingSenderVtbl = 0x57e6f08;
constexpr uint32_t kSenderInner = 0x50;

// Player interface (DjPlayerUnit + 0x158) vtable and the slots we use.
constexpr uint32_t kRvaPlayerIfaceVtbl = 0x57e92d8;
constexpr int kSlotSetPartMute = 82;  // void (IPlayer*, PART, bool)
constexpr int kSlotSetPartIso = 83;   // void (IPlayer*, PART, double 0..1)
constexpr uint32_t kRvaSetPartMute = 0x2e2c260;
constexpr uint32_t kRvaSetPartIso = 0x2e2c240;
constexpr uint8_t kSetPartIsoBytes[] = {0x48, 0x8b, 0x89, 0x00, 0x01, 0x00, 0x00, 0x48, 0x85, 0xc9, 0x0f, 0x85};

// IPlayer -> StretchablePlayerCore* at +0x100; core -> multi-part audio source
// at +0x2c8 (both shifted by +0x8/+0x10 versus 7.2.14; the source keeps its
// parts array at +0xe8 with the count at +0xf4 and the per-part gain float at +4).
constexpr uint32_t kIfaceCore = 0x100;
constexpr uint32_t kCoreSource = 0x2c8;

// Lazy-constructed settings facade (rekordbox3.settings): the accessor does
// operator new (0x18) + ctor 0x1e6cd40 and xchg's the pointer into this global.
// The facade holds a juce::PropertySet* at +0x10 (7.2.14: +0x8); its
// StringPairArray keeps keys (juce::StringArray) at +0x08 (data, count at +0x14)
// and values (juce::StringArray, i.e. char* per entry) at +0x18; see
// PropertySet::getIntValue at 0x2a89cf0.
constexpr uint32_t kRvaSettingsInstance = 0x611aa20;
constexpr uint32_t kSettingsPropertySet = 0x10;
constexpr uint32_t kPropKeysData = 0x08, kPropKeysCount = 0x14, kPropValuesData = 0x18;
// "DjLayout" bit flags: 0x2 = 2 decks, 0x4 = 4 decks, 0x10 horizontal,
// 0x100 vertical, 0x1000 browse. It changes live when the layout is switched.
constexpr char kDjLayoutKey[] = "DjLayout";
constexpr char kEnable4StemsKey[] = "Enable4Stems";  // "0" = VOCAL/INST/DRUMS, "1" = + BASS

}  // namespace rb

// JUCE 8.0.8 juce::Component layout as compiled into rekordbox 7.2.19 ("JUCE v8.0.8").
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
constexpr uint32_t kRvaMixerGapImm = 0x18ffdf2;  // B9 70 00 00 00
constexpr int kMixerGap2Deck = 0x70;
constexpr int kStemColumnW = 40;
constexpr uint32_t kRvaMixerPanelVtbl = 0x39f0b58;  // MixerControlPanel
constexpr int kSlotResized = 39;   // juce::Component::resized (was 35 in 7.2.14)
constexpr uint32_t kRvaMixerPanelResized = 0x186f280;
constexpr uint32_t kRvaIatMidiInOpen = 0x3514df8;  // rekordbox.exe import slot of winmm!midiInOpen
constexpr uint32_t kMixerBoxRect = 0x390;   // Rectangle<int> of the mixer box, relative to the panel
constexpr uint32_t kMixerDeckRects = 0x2b0;  // Array<Rectangle<int>> deck areas: data, +0xc count

// STEM ISO value v in [0,1] maps to gainTable[round(v*255)];
// 0 -> silence, 128/255 -> 1.0 (0 dB), 1 -> ~1.995 (+6 dB).
constexpr int kIsoSteps = 255;
constexpr int kIsoUnity = 128;
// The table the setter uses (iso core 0x301b860: vmulsd 255.0, round, lea, vmovss
// [rax+r8*4]); an identical copy at 0x573d300 serves other code.
constexpr uint32_t kRvaIsoGainTable = 0x5753020;  // float[256]

// ---- STEM waveform ("STEM Waveform Display" = Enable)
// The scrolling (zoomed) waveform is computed from PCM by the WaveDataZoom
// worker (0x25ae2e0, r13 = its inner object). With a non-empty "hidden parts"
// list it reads every visible stem part separately (part index = PART + 1,
// stereo float frames of 16 bytes) and sums them before building the waveform;
// with an empty list it reads the full mix instead. Stub contract at both sites
// (verified for 7.2.19): edi = 1-based part index, ebp = start, ebx = count,
// r13 = inner, 5th argument of the part read at [rsp+20h].
constexpr uint32_t kRvaZoomStemGate = 0x25ae8fb;  // cmp dword [rdi+0Ch],0 / je full_mix
constexpr uint8_t kZoomStemGateBytes[] = {0x83, 0x7f, 0x0c, 0x00, 0x0f, 0x84, 0xaa, 0x01, 0x00, 0x00};
constexpr uint32_t kRvaZoomFullMixPath = 0x25aeaaf;
constexpr uint32_t kRvaZoomPartRead = 0x25ae9dd;  // call [rax+30h] (read part PCM) / cmp eax,ebp
constexpr uint8_t kZoomPartReadBytes[] = {0xff, 0x50, 0x30, 0x3b, 0xc5};
constexpr uint32_t kZoomInnerState = 0x6d8;  // inner -> deck player state (= *(IPlayer + kIfaceState))
// 7.2.14: 0xf8. The IPlayer sub-object grew by 0x10 (core 0xf0 -> 0x100); the
// iface methods load [this+0x108] and never [this+0xf8]. Confirm live (STEM waveform).
constexpr uint32_t kIfaceState = 0x108;
// WidgetWaveView (one per zoomed waveform) and how to make it redraw. Fields
// behind its juce::Component base moved +0x10 with JUCE 8 (7.2.14 values in
// parentheses where they differ).
constexpr uint32_t kRvaWaveWidgetCompVtbl = 0x3a84ea0;  // vtable of its juce::Component base (COL offset 0x648)
constexpr uint32_t kWaveWidgetComp = 0x648;              // offset of that base in the object
constexpr uint32_t kWidgetWaveData = 0x898;      // WaveData* (WaveDataZoom for zoomed views) (0x888)
constexpr uint32_t kRvaWaveDataZoomVtbl = 0x395a058;
constexpr uint32_t kWaveDataZoomInner = 0x38;
constexpr uint32_t kWidgetFlags = 0x7f0;         // bit 0 = STEM waveform shown, 0x20 << PART = part visible (0x7e0)
constexpr uint32_t kWidgetLock = 0x8d0;          // juce::SpinLock (0x8c0)
constexpr uint32_t kWidgetUpdater = 0x758;       // base sub-object whose vtable slot 5 schedules the repaint (0x748)
constexpr uint32_t kWidgetTextureSlots = 0x9d8;  // std::map<int, Slot*>; a tile is uploaded when slot +0x50 differs (0x9c8)
constexpr uint32_t kTextureSlotWidth = 0x50;
// Visible tile range, as the painter computes it:
// f([w+kWidgetViewPos], [w+kWidgetViewLength], [w+kWidgetViewWidth], tileWidth = [w+kWidgetTileWidth], int out[2], false)
constexpr uint32_t kRvaVisibleTiles = 0x1a1b730;
constexpr uint32_t kWidgetViewPos = 0x808, kWidgetViewLength = 0x820, kWidgetViewWidth = 0x80c;  // (0x7f8, 0x810, 0x7fc)
constexpr uint32_t kWidgetTileWidth = 0x854;  // (0x844)
constexpr uint32_t kWidgetImage = 0x8c8, kWidgetImage2 = 0x8c0;  // rendered images (0x8b8, 0x8b0)
// Image: ref count at +0x220, tile map std::map<int, Tile*> at +0x280 guarded by
// a SpinLock at +0x27c, tile render parameters at +0x234..+0x277 (all -0x20 vs
// 7.2.14; see the tile job at 0x1a37430).
constexpr uint32_t kImgRef = 0x220, kImgTileLock = 0x27c, kImgTiles = 0x280;
constexpr uint32_t kImgInitData = 0x240, kImgInitSource = 0x248;  // TileInit pointer args
constexpr uint32_t kImgInitArgs = 0x250;    // TileInit int args x4
constexpr uint32_t kImgRenderArg = 0x234;   // TileRender first int arg
constexpr uint32_t kImgRenderArgs = 0x260;  // TileRender int args x3
constexpr uint32_t kImgColor = 0x26c;       // TileRender colour, 12 bytes passed by pointer
constexpr uint32_t kRvaOperatorNew = 0x280dfc8;
constexpr uint32_t kTileSize = 0xd78, kTileRef = 0x8;
constexpr uint32_t kRvaTileCtor = 0x25ba4e0;    // (tile, true)
constexpr uint32_t kRvaTileInit = 0x25b0940;    // (tile, data, source, int x4)
constexpr uint32_t kRvaTileRender = 0x25ba860;  // (tile, index, ...) < 0 = failed
// Stem parts of the zoom worker: container at inner + 0x6e8; part count =
// StemCount(StemMode()); PartsReady(container, PART + 1, start, count).
constexpr uint32_t kZoomStemContainer = 0x6e8;
constexpr uint32_t kZoomHiddenCount = 0x6cc;  // count of the hidden-parts list the cached waveform was computed with
constexpr uint32_t kRvaStemMode = 0x2cdce60, kRvaStemCount = 0x2cdcde0, kRvaStemPartReady = 0x2cec7a0;
constexpr uint32_t kRvaSpinLockEnter = 0x2a61a40;
constexpr char kStemWaveformKey[] = "StemWaveformDisplay";

// ---- Import (File > Import > Import Folder, case in the command handler at 0x1824840:
// AppSettings -> LibraryProtected -> FileChooser -> Importer -> ImportPaths)
constexpr uint32_t kRvaImporter = 0x1380ab0;     // returns the importer
constexpr uint32_t kRvaImportPaths = 0x1f34470;  // int (importer, const juce::StringArray&, 0, false, false)
constexpr uint32_t kRvaAppSettings = 0x1dbf8c0;  // lazy app-settings singleton (not the rekordbox3.settings facade)
constexpr uint32_t kRvaLibraryProtected = 0x1dd5460;  // bool (settings): import is refused while on
constexpr uint32_t kRvaStringFromWide = 0x2a6e3e0;    // juce::String::String(const wchar_t*)
constexpr uint32_t kRvaStringDtor = 0x2a6e690;
// Main database (master.db) queries, as the playlist helpers at 0x2148800 run them:
// int DbQuery(&db, const juce::String& sql, juce::var* rows) -> 0 = ok; rows[i]["Column"].
constexpr uint32_t kRvaMainDb = 0x5dee9b8;
constexpr uint32_t kRvaDbQuery = 0x1e5b550;
constexpr uint32_t kRvaVarInit = 0x2a5c950, kRvaVarDtor = 0x2a5c930, kRvaVarCount = 0x2a5b890;
constexpr uint32_t kRvaVarIndex = 0x2a5b830, kRvaVarProperty = 0x2a5ba10, kRvaVarToString = 0x2a5c300;

// ---- Ported back from 7.2.20 (added there after the 7.2.19 port), 2026-11-29.
// Method: each 7.2.20 anchor function (comments in rb_7_2_20.h) re-found in
// this exe by masked signature (tools/sigport.py port_code, 99-100 % same),
// the same instruction quoted at its 7.2.19 address, and a second clue from
// RTTI (vtable slot / owner) or the import directory. All field offsets are
// unchanged from 7.2.20; only RVAs moved. Scripts: work/port7219_*.py.

// MIDI out import slots (check_offsets.py: == winmm import thunks; sigport
// 1/1, 1/1, 4/4 code refs agree).
constexpr uint32_t kRvaIatMidiOutOpen = 0x3514de0;
constexpr uint32_t kRvaIatMidiOutShortMsg = 0x3514d90;
constexpr uint32_t kRvaIatMidiOutClose = 0x3514e38;

// Player side. IPlayer vtable 0x57e92d8 slot 37 = 0x2e2edd0:
// 0x2e2edd4: mov rcx, qword ptr [rcx + 0x168]
constexpr uint32_t kIfacePositionObj = 0x168;
// DjSyncMasterBehavior vtable 0x57ee8c8 (RTTI) slot 4 = 0x2e9c210, the per-tick
// update: 0x2e9c720: vmovsd qword ptr [rdi + 0x138], xmm1 (seconds),
// 0x2e9c39c: vmovsd qword ptr [rdi + 0x120], xmm1 (BPM),
// 0x2e9c2b6: mov dword ptr [rdi + 0x1a8], ecx (tempo ratio).
constexpr uint32_t kPositionSeconds = 0x138;
constexpr uint32_t kBehaviorBpm = 0x120;
constexpr uint32_t kBehaviorTempoRatio = 0x1a8;
// Audio running, same update as 7.2.20: 0x2e9c7ca: call 0x14110f660 /
// 0x2e9c7cf: mov byte ptr [rdi + 0x190], al.
constexpr uint32_t kBehaviorAudioRunning = 0x190;
// 0x2e2eef4: mov r8, qword ptr [rcx + 0x120] (IPlayer method, 7.2.20 0x2ef06d4)
constexpr uint32_t kIfacePlayerState = 0x120;
// 0x1114b12: cmp byte ptr [rcx + 0x10], 0 and 0x2e0f61e: cmp byte ptr [rcx + 0x10], 0
constexpr uint32_t kPlayerStatePlaying = 0x10;
// DjPlayerState vtable 0x57e6d10 (RTTI) slot 2 = 0x2e0f660, the method that
// loads [rcx + 0x30] in both builds (7.2.20: slot 2 = 0x2ed0960, same body).
// The UiPlayer sub-object behind it keeps COL offset 0x3f0: UiPlayer vtable
// 0x3ddb348 slot 0 = 0x256bbc0: sub rcx, 0x3f0.
constexpr uint32_t kPlayerStateUiPlayer = 0x30;
// Loaded track's content ID at sub-object +0x170 (complete UiPlayer +0x560),
// as in 7.2.20. Load handler 0x259bff0: 0x259c42e: mov rdx, qword ptr [rdi + 0x4d0] /
// 0x259c43e: mov eax, dword ptr [rdx + 8] / 0x259c441: mov dword ptr [rdi + 0x560], eax /
// 0x259c447: mov rcx, qword ptr [rdi + 0x5c8] / 0x259c451: mov dword ptr [rcx + 0x2c], eax;
// unload path 0x2591d80: 0x2591db1: xor esi, esi ... 0x25925df: mov dword ptr [rdi + 0x560], esi.
constexpr uint32_t kUiPlayerContentId = 0x170;

// Mixer widgets (vtables: sigport code refs agree, rb.vt_owner names the class;
// each class's ctor stores that vtable and initialises the value field).
// EqControlComp ctor 0x1863fc0: 0x1864001: mov rsi, rcx /
// 0x1864062: lea rcx, [rip + 0x218b9b7] -> 0x39efa20 / 0x1864069: mov qword ptr [rsi], rcx /
// 0x1864956: movabs rax, 0x3fe0000000000000 / 0x1864960: mov qword ptr [rsi + 0x270], rax /
// 0x1864967: mov qword ptr [rsi + 0x278], rax / 0x186496e: mov qword ptr [rsi + 0x280], rax
constexpr uint32_t kRvaEqControlCompVtbl = 0x39efa20;  // .?AVEqControlComp@@
constexpr uint32_t kEqHiValue = 0x270;
constexpr uint32_t kEqMidValue = 0x278;
constexpr uint32_t kEqLowValue = 0x280;
// MixerControlComp ctor 0x1865ae0: 0x1865b16: mov rdi, rcx /
// 0x1865b8d: lea rax, [rip + 0x218a11c] -> 0x39efcb0 / 0x1865b94: mov qword ptr [rdi], rax /
// 0x1865c46: movabs rax, 0x3fe0000000000000 / 0x1865c50: mov qword ptr [rdi + 0x260], rax
constexpr uint32_t kRvaMixerControlCompVtbl = 0x39efcb0;  // .?AVMixerControlComp@@
constexpr uint32_t kTrimValue = 0x260;
// CrossFaderComp ctor 0x1869400: 0x1869428: mov r12, rcx /
// 0x1869494: lea rax, [rip + 0x218707d] -> 0x39f0518 / 0x186949b: mov qword ptr [r12], rax /
// 0x1869588: movabs rax, 0x3fe0000000000000 / 0x1869592: mov qword ptr [r12 + 0x2d8], rax
constexpr uint32_t kRvaCrossFaderCompVtbl = 0x39f0518;  // .?AVCrossFaderComp@@
constexpr uint32_t kCrossfaderValue = 0x2d8;
// ChannelFaderComp ctor 0x1868150: 0x1868172: mov rdi, rcx / 0x1868175: xor r14d, r14d /
// 0x18681ef: lea rcx, [rip + 0x2187eaa] -> 0x39f00a0 / 0x18681f6: mov qword ptr [rdi], rcx /
// 0x1868250: mov qword ptr [rdi + 0x238], r14
constexpr uint32_t kRvaChannelFaderCompVtbl = 0x39f00a0;  // .?AVChannelFaderComp@@
constexpr uint32_t kChannelFaderValue = 0x238;
// CFX (see 7.2.20). CFXPanel ctor 0x16ce950 (one caller):
// 0x16ce99c: lea rax, [rip + 0x22a7ecd] -> 0x3976870 / 0x16ce9a3: mov qword ptr [rsi], rax /
// 0x16cea7d: call 0x1416ab530 / 0x16cea8e: mov qword ptr [rsi + 0x168], rax.
constexpr uint32_t kRvaCfxPanelVtbl = 0x3976870;  // .?AVCFXPanel@effectGui@@
constexpr uint32_t kCfxPanelBehavior = 0x168;
// RbxCfxControlBehavior ctor 0x16ab530: 0x16ab557: lea rax, [rip + 0x22bf9e2] -> 0x396af40 /
// 0x16ab55e: mov qword ptr [rsi], rax / 0x16ab617: mov dword ptr [rsi + 0xd8], 0x3f000000;
// slot 1 0x16adcc0: 0x16adf45: vucomiss xmm0, dword ptr [rdi + r14*4 + 0xd8].
constexpr uint32_t kRvaCfxControlBehaviorVtbl = 0x396af40;  // .?AVRbxCfxControlBehavior@effectGui@@
constexpr uint32_t kCfxValues = 0xd8;


// ---- Update manager ("Upmgr rekordbox.exe"), ported from 7.2.20 2026-11-29:
// launcher by signature (sigport port_code 0x1ecc380 -> unique 34 B window,
// function 100 % same), same prologue: 0x1e411c0: mov qword ptr [rsp + 8], rbx /
// 0x1e411ca: mov rdi, rcx. Its caller 0x1acfbb0 ported to 0x1a48170 (99 % same),
// where the automatic check reads:
// 0x1a48541: lea rdx, [rip + 0x2041514] -> 0x3a89a5c "-ua"
// 0x1a48558: call 0x1e411c0
constexpr uint32_t kRvaUpdaterLaunch = 0x1e411c0;
constexpr uint32_t kRvaUpdaterAutoCall = 0x1a48558;

// 1 ms echo (InstallEchoMs): effectGui::FxBeatParameter::beatDown(this, double bpm), a leaf
// (no .pdata; int3 padding before it). Found by its code, unique in .text: flags at +0x00
// (bit 0 = has a ms mode, bit 16 = reversed list: bt edi, 0x10), ms mode on at +0x04, step
// index at +0x28, step count at +0x14 (the nums Array's size):
//   0x1700a90: push rdi / mov edi, dword ptr [rcx] / ... / cmp dword ptr [rcx + 4], r8d /
//   mov eax, dword ptr [rcx + 0x28] / lea rsi, [rcx + 0x14] / bt edi, 0x10
// The same layout as the macOS FxBeatParameter (ms at +0x2c, its floor / ceiling at +0x30 /
// +0x34, juce::String name at +0x38; checked in 7.2.20 only: getText / getTimeMsec / create are
// in rb_7_2_20.h's comment). ECHO's entry in createInstances: "echo", ms 10..4000 (0xa / 0xfa0).
constexpr uint32_t kRvaFxBeatDown = 0x1700a90;
constexpr uint8_t kFxBeatDownBytes[] = {0x40, 0x57, 0x8b, 0x39, 0x48, 0x8b, 0xd1, 0xc5, 0xf8, 0x28, 0xe1, 0x85, 0xff, 0x0f, 0x84, 0xa9, 0x01, 0x00, 0x00, 0xc5, 0xfb, 0x10, 0x2d, 0x6d, 0xf4, 0x0f, 0x04, 0x45, 0x33, 0xc0, 0x48, 0x89, 0x74, 0x24, 0x20, 0x48, 0x89, 0x5c, 0x24, 0x10, 0x44, 0x39, 0x41, 0x04, 0x75, 0x2c, 0x8b, 0x41, 0x28, 0x48, 0x8d, 0x71, 0x14, 0x0f, 0xba, 0xe7, 0x10};
// Its four calls (e8 rel32), patched to HookBeatDown; second clue = the caller:
//   0x170e61b: in 0x170e460, RbxMultiFxUnitPanel vtable slot 1 (COL offset 240: its button click)
//   0x17113cb: in 0x1711340, RbxMultiFxUnitPanel::beatDown(int) (3 direct callers, like single's)
//   0x171d4ca: in 0x171d370, RbxSingleFxUnitPanel vtable slot 1 (COL offset 240: its button click)
//   0x172089c: in 0x1720810, RbxSingleFxUnitPanel::beatDown() (3 direct callers)
constexpr uint32_t kRvaFxBeatDownCallMultiClick = 0x170e61b;
constexpr uint32_t kRvaFxBeatDownCallMulti = 0x17113cb;
constexpr uint32_t kRvaFxBeatDownCallSingleClick = 0x171d4ca;
constexpr uint32_t kRvaFxBeatDownCallSingle = 0x172089c;

}  // namespace rb

}  // namespace v7_2_19
