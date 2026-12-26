// StemMixer - per-stem volume sliders for rekordbox 7.2.19 / 7.2.20 (offset tables in src/offsets/).
//
// Built as a proxy VERSION.dll: rekordbox.exe imports VERSION.dll, so a copy
// placed next to the exe is loaded at process start. All real version.dll
// exports are forwarded to the system copy.
//
// What it does:
//  * inline-hooks the deck player factory to learn every audio graph that owns
//    deck players (graph + R->kGraphPlayersData = juce::Array of player
//    decorators wrapping the player interfaces, deck order)
//  * vtable-hooks IPlayer::setPartIsoValue / setPartMute so changes made by
//    rekordbox itself (STEM ISO knobs, MIDI) are mirrored into the sliders
//  * shows a small always-on-top panel with 4 decks x 4 stem faders that call
//    IPlayer::setPartIsoValue (the same path the STEM ISO knobs use)
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _CRT_SECURE_NO_WARNINGS
#include <windows.h>
#include <windowsx.h>
#include <mmsystem.h>
#include <commctrl.h>
#include <objidl.h>
#include <gdiplus.h>
#include <shlobj.h>

#include <algorithm>
#include <atomic>
#include <climits>
#include <map>
#include <memory>
#include <cmath>
#include <cstdarg>
#include <cstddef>
#include <cstdio>
#include <mutex>
#include <string>
#include <vector>

#include "offsets.h"
#include "deckstate.h"

#pragma comment(lib, "comctl32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "gdiplus.lib")
#pragma comment(lib, "winmm.lib")
#pragma comment(linker, "/manifestdependency:\"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='amd64' publicKeyToken='6595b64144ccf1df' language='*'\"")

#define FWD(name) __pragma(comment(linker, "/export:" #name "=C:\\Windows\\System32\\version." #name))
FWD(GetFileVersionInfoA)
FWD(GetFileVersionInfoByHandle)
FWD(GetFileVersionInfoExA)
FWD(GetFileVersionInfoExW)
FWD(GetFileVersionInfoSizeA)
FWD(GetFileVersionInfoSizeExA)
FWD(GetFileVersionInfoSizeExW)
FWD(GetFileVersionInfoSizeW)
FWD(GetFileVersionInfoW)
FWD(VerFindFileA)
FWD(VerFindFileW)
FWD(VerInstallFileA)
FWD(VerInstallFileW)
FWD(VerLanguageNameA)
FWD(VerLanguageNameW)
FWD(VerQueryValueA)
FWD(VerQueryValueW)

namespace {

constexpr int kDecks = 4;
constexpr int kStems = 4;

// Column order on screen. The PART id behind each column comes from the ini
// file (rekordbox's internal enum order is not exposed anywhere readable).
const wchar_t* kStemNames[kStems] = {L"VOCAL", L"INST", L"BASS", L"DRUMS"};
int g_partId[kStems] = {1, 0, 3, 2};  // default: PART {INST=0, VOCAL=1, DRUMS=2, BASS=3}

uintptr_t g_base = 0;
// Offsets of the running rekordbox build (offsets.h), chosen by SelectTable()
// in DllMain before anything else reads one. Never null after that: StemMixer
// stays inactive on an unknown build.
const OffsetTable* R = nullptr;
// A U32 table value that exists for this build (kAbsent = not ported yet).
inline bool Has(uint32_t v) { return v != kAbsent; }
HMODULE g_self = nullptr;
wchar_t g_logPath[MAX_PATH];
wchar_t g_iniPath[MAX_PATH];

std::mutex g_mx;
std::vector<void*> g_graphs;              // audio graphs that own deck players
int g_value[kDecks][kStems];              // slider positions 0..255
// Each stem is IN (pad lit) or OUT (pad dark); a pad tap flips it. Levels in between keep the
// state, so a tap finishes a jog fade: turning an IN stem down -> tap kills, turning an OUT
// stem up -> tap brings it to 0 dB. Zero-initialised = every stem IN. Same rule as macOS.
std::atomic<bool> g_out[kDecks][kStems];

// Silence makes a stem OUT, 0 dB or above makes it IN. Called on every level change.
void TrackInOut(int deck, int stem) {
  int v = g_value[deck][stem];
  if (v == 0) g_out[deck][stem] = true;
  else if (v >= R->kIsoUnity) g_out[deck][stem] = false;
}
void* g_lastSource[64];                   // (graph, deck) -> last seen audio source, for track change detection

HWND g_wnd = nullptr;
HWND g_slider[kDecks][kStems];
HWND g_label[kDecks][kStems];
HWND g_deckTitle[kDecks];
HWND g_midiStatus = nullptr;  // learn prompts / MIDI help line
std::vector<HWND> g_deckCtl[kDecks];      // every control belonging to a deck column
int g_shownDecks = 0;
unsigned g_timerTicks = 0;
const float* g_gainTable = nullptr;
HWND g_owner = nullptr;                   // rekordbox main window
HWND g_strip[kDecks];                     // in-mixer stem faders, one per channel
bool g_fourStems = false;

thread_local bool t_ourCall = false;

constexpr UINT WM_APP_SYNC = WM_APP + 1;
constexpr int kHotkeyId = 0x5157;

// The file stays open: opening and closing it per line cost milliseconds each, and
// with [Midi] LogOut=1 Log runs ~250x/s on rekordbox's MIDI output thread, which made
// the controller feel frozen at times. The mutex keeps lines from different threads whole.
std::mutex g_logMx;
FILE* g_logFile = nullptr;

void Log(const char* fmt, ...) {
  std::lock_guard<std::mutex> lk(g_logMx);
  if (!g_logFile) g_logFile = _wfopen(g_logPath, L"a");
  FILE* f = g_logFile;
  if (!f) return;
  SYSTEMTIME st;
  GetLocalTime(&st);
  fprintf(f, "%02d:%02d:%02d.%03d ", st.wHour, st.wMinute, st.wSecond, st.wMilliseconds);
  va_list ap;
  va_start(ap, fmt);
  vfprintf(f, fmt, ap);
  va_end(ap);
  fputc('\n', f);
  fflush(f);  // readers (tools/gains.py, live.ps1 gate) see every line at once
}

// ---------------------------------------------------------------- memory access

template <class T>
bool SafeRead(const void* p, T* out) {
  __try {
    memcpy(out, p, sizeof(T));
    return true;
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return false;
  }
}

using SetPartIsoFn = void(__fastcall*)(void* iface, int part, double value);
using SetPartMuteFn = void(__fastcall*)(void* iface, int part, bool mute);
using CreateDeckPlayerFn = void*(__fastcall*)(void* graph, void* cfg, void* a3, void* a4);

SetPartIsoFn g_origSetIso = nullptr;
SetPartMuteFn g_origSetMute = nullptr;
CreateDeckPlayerFn g_origCreate = nullptr;

// Strips DjPlayerStreamingEventSender decorators; returns the real player or null.
void* UnwrapPlayer(void* p) {
  for (int depth = 0; p && depth < 4; ++depth) {
    uintptr_t vt = 0;
    if (!SafeRead(p, &vt)) return nullptr;
    if (vt == g_base + R->kRvaPlayerIfaceVtbl) return p;
    if (vt != g_base + R->kRvaStreamingSenderVtbl) return nullptr;
    if (!SafeRead(static_cast<char*>(p) + R->kSenderInner, &p)) return nullptr;
  }
  return nullptr;
}

bool CallSetIso(void* iface, int part, double v) {
  __try {
    t_ourCall = true;
    g_origSetIso(iface, part, v);
    t_ourCall = false;
    return true;
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    t_ourCall = false;
    return false;
  }
}

bool SafeStrEq(const char* p, const char* lit) {
  __try {
    return p && strcmp(p, lit) == 0;
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return false;
  }
}

bool SafeAtoi(const char* p, int* out) {
  __try {
    if (!p) return false;
    *out = atoi(p);
    return true;
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return false;
  }
}

// Reads an integer value from rekordbox's live settings (rekordbox3.settings).
bool ReadSettingInt(const char* key, int* out) {
  char* inst = nullptr;
  char* props = nullptr;
  if (!SafeRead(reinterpret_cast<void*>(g_base + R->kRvaSettingsInstance), &inst) || !inst) return false;
  if (!SafeRead(inst + R->kSettingsPropertySet, &props) || !props) return false;
  const char** keys = nullptr;
  const char** values = nullptr;
  int n = 0;
  if (!SafeRead(props + R->kPropKeysData, &keys) || !SafeRead(props + R->kPropKeysCount, &n) ||
      !SafeRead(props + R->kPropValuesData, &values) || !keys || !values || n <= 0 || n > 100000)
    return false;
  for (int i = 0; i < n; ++i) {
    const char* k = nullptr;
    if (!SafeRead(keys + i, &k) || !SafeStrEq(k, key)) continue;
    const char* v = nullptr;
    return SafeRead(values + i, &v) && SafeAtoi(v, out);
  }
  return false;
}

// Number of decks in the current rekordbox layout (2 or 4), 0 if unknown.
int ReadDeckCount() {
  int layout = 0;
  if (!ReadSettingInt(R->kDjLayoutKey, &layout)) return 0;
  if (layout & 0x4) return 4;
  if (layout & 0x2) return 2;
  return 0;
}

bool FourStemsEnabled() {
  int v = 0;
  return ReadSettingInt(R->kEnable4StemsKey, &v) && v != 0;
}

// Deck players of one graph, in deck order. None for a graph with a single player: rekordbox
// has a second one of those, and its player is not deck 1.
int GraphPlayers(void* graph, void** out, int max) {
  void** data = nullptr;
  int n = 0;
  auto g = static_cast<char*>(graph);
  if (!SafeRead(g + R->kGraphPlayersData, &data) || !SafeRead(g + R->kGraphPlayersCount, &n)) return 0;
  if (!data || n < 2 || n > 16) return 0;
  int k = 0;
  for (int i = 0; i < n && k < max; ++i) {
    void* p = nullptr;
    SafeRead(data + i, &p);
    out[k++] = UnwrapPlayer(p);
  }
  return k;
}

int DeckOfIface(void* iface) {
  std::lock_guard<std::mutex> lk(g_mx);
  for (void* g : g_graphs) {
    void* players[16];
    int n = GraphPlayers(g, players, 16);
    for (int i = 0; i < n; ++i)
      if (players[i] == iface) return i;
  }
  return -1;
}

void ApplyStem(int deck, int stem) {
  TrackInOut(deck, stem);
  double v = g_value[deck][stem] / double(R->kIsoSteps);
  std::lock_guard<std::mutex> lk(g_mx);
  for (void* g : g_graphs) {
    void* players[16];
    int n = GraphPlayers(g, players, 16);
    if (deck < n && players[deck]) CallSetIso(players[deck], g_partId[stem], v);
  }
}

void ApplyDeck(int deck) {
  for (int s = 0; s < kStems; ++s) ApplyStem(deck, s);
}

// Gains live in the per-track audio source, so a freshly loaded track starts
// at unity again. Re-apply non-unity faders whenever a deck's source changes.
void PollTrackChanges() {
  std::vector<int> changed;
  {
    std::lock_guard<std::mutex> lk(g_mx);
    for (size_t gi = 0; gi < g_graphs.size(); ++gi) {
      void* players[16];
      int n = GraphPlayers(g_graphs[gi], players, 16);
      for (int d = 0; d < n && d < kDecks; ++d) {
        void* core = nullptr;
        void* src = nullptr;
        if (players[d]) {
          SafeRead(static_cast<char*>(players[d]) + R->kIfaceCore, &core);
          if (core) SafeRead(static_cast<char*>(core) + R->kCoreSource, &src);
        }
        size_t slot = (gi * kDecks + d) % 64;
        if (g_lastSource[slot] != src) {
          g_lastSource[slot] = src;
          if (src) changed.push_back(d);
        }
      }
    }
  }
  for (int d : changed) {
    bool any = false;
    for (int s = 0; s < kStems; ++s) any |= g_value[d][s] != R->kIsoUnity;
    if (any) {
      Log("deck %d: new audio source, re-applying stem levels", d + 1);
      ApplyDeck(d);
    }
  }
}

// ---------------------------------------------------------------- hooks

void* __fastcall HookCreateDeckPlayer(void* graph, void* cfg, void* a3, void* a4) {
  void* r = g_origCreate(graph, cfg, a3, a4);
  std::lock_guard<std::mutex> lk(g_mx);
  bool known = false;
  for (void* g : g_graphs) known |= g == graph;
  if (!known) {
    g_graphs.push_back(graph);
    Log("audio graph %p registered", graph);
  }
  int n = 0;
  SafeRead(static_cast<char*>(graph) + R->kGraphPlayersCount, &n);
  Log("deck player created: graph %p, players now %d", graph, n);
  return r;
}

void __fastcall HookSetIso(void* iface, int part, double value) {
  g_origSetIso(iface, part, value);
  if (t_ourCall) return;
  int deck = DeckOfIface(iface);
  Log("rekordbox setPartIsoValue: deck %d part %d value %.3f", deck + 1, part, value);
  if (deck < 0 || deck >= kDecks) return;
  for (int s = 0; s < kStems; ++s) {
    if (g_partId[s] != part) continue;
    g_value[deck][s] = int(std::lround(value * R->kIsoSteps));
    TrackInOut(deck, s);
    if (g_wnd) PostMessageW(g_wnd, WM_APP_SYNC, deck, s);
  }
}

// Safety net: re-sends every non-unity level (cheap, and harmless when unchanged),
// in case rekordbox resets the stem gains somewhere without going through the hook.
void ReapplyLevels() {
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s)
      if (g_value[d][s] != R->kIsoUnity) ApplyStem(d, s);
}

// Loading a track makes rekordbox unmute every stem part of the deck at once
// (parts 0, 1, 2 within the same millisecond). That is used to reset the deck's
// stem knobs to 0 dB for the new track.
ULONGLONG g_unmuteTime[kDecks][kStems];

void ResetDeckLevels(int d) {
  for (int s = 0; s < kStems; ++s) g_value[d][s] = R->kIsoUnity;
  ApplyDeck(d);
  for (int s = 0; s < kStems; ++s)
    if (g_wnd) PostMessageW(g_wnd, WM_APP_SYNC, d, s);
  Log("deck %d: track loaded, stem levels reset", d + 1);
}

void __fastcall HookSetMute(void* iface, int part, bool mute) {
  g_origSetMute(iface, part, mute);
  int d = DeckOfIface(iface);
  Log("rekordbox setPartMute: deck %d part %d mute %d", d + 1, part, int(mute));
  if (d < 0 || d >= kDecks || part < 0 || part >= kStems || mute) return;
  ULONGLONG now = GetTickCount64();
  g_unmuteTime[d][part] = now;
  for (int p = 0; p < 3; ++p)  // INST, VOCAL, DRUMS exist in both 3- and 4-stem mode
    if (now - g_unmuteTime[d][p] > 50) return;
  for (int p = 0; p < kStems; ++p) g_unmuteTime[d][p] = 0;
  ResetDeckLevels(d);
}

bool PatchVtableSlot(int slot, void* hook, void** orig, uint32_t expectRva) {
  auto entry = reinterpret_cast<uintptr_t*>(g_base + R->kRvaPlayerIfaceVtbl) + slot;
  if (*entry != g_base + expectRva) return false;
  DWORD old;
  if (!VirtualProtect(entry, sizeof(*entry), PAGE_READWRITE, &old)) return false;
  *orig = reinterpret_cast<void*>(*entry);
  *entry = reinterpret_cast<uintptr_t>(hook);
  VirtualProtect(entry, sizeof(*entry), old, &old);
  return true;
}

bool InlineHook(uintptr_t target, const uint8_t* prologue, size_t len, void* hook, void** orig) {
  if (memcmp(reinterpret_cast<void*>(target), prologue, len) != 0 || len < 14) return false;
  auto tramp = static_cast<uint8_t*>(VirtualAlloc(nullptr, 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE));
  if (!tramp) return false;
  // trampoline: original (position independent) prologue, then jmp [rip+0] -> target+len
  memcpy(tramp, prologue, len);
  uint8_t* j = tramp + len;
  j[0] = 0xff; j[1] = 0x25; *reinterpret_cast<uint32_t*>(j + 2) = 0;
  *reinterpret_cast<uintptr_t*>(j + 6) = target + len;
  FlushInstructionCache(GetCurrentProcess(), tramp, 64);

  DWORD old;
  if (!VirtualProtect(reinterpret_cast<void*>(target), len, PAGE_EXECUTE_READWRITE, &old)) return false;
  auto t = reinterpret_cast<uint8_t*>(target);
  t[0] = 0xff; t[1] = 0x25; *reinterpret_cast<uint32_t*>(t + 2) = 0;
  *reinterpret_cast<uintptr_t*>(t + 6) = reinterpret_cast<uintptr_t>(hook);
  for (size_t i = 14; i < len; ++i) t[i] = 0x90;
  VirtualProtect(reinterpret_cast<void*>(target), len, old, &old);
  FlushInstructionCache(GetCurrentProcess(), t, len);
  *orig = tramp;
  return true;
}

// Widens the gap between the two decks in the 2-deck layout and keeps the
// mixer itself at its original size in the middle of that gap.
using ResizedFn = void(__fastcall*)(void* self);
ResizedFn g_origMixerResized = nullptr;

void __fastcall HookMixerResized(void* self) {
  auto p = static_cast<char*>(self);
  int* rects = nullptr;
  int n = 0;
  int saved[8];
  bool adjusted = false;
  if (SafeRead(p + R->kMixerDeckRects, &rects) && SafeRead(p + R->kMixerDeckRects + 0xc, &n) && rects && n == 2) {
    int gap = rects[4] - (rects[0] + rects[2]);  // Rectangle<int> {x, y, w, h} x 2
    // The two deck areas share the panel width, so an odd width rounds their
    // sizes and leaves the gap 191 or 193 instead of 192 (live 7.2.20: panel
    // 2013 wide -> areas 911 + gap 191 + 911), so accept +-1.
    const int want = R->kMixerGap2Deck + 2 * R->kStemColumnW;
    if (gap >= want - 1 && gap <= want + 1) {
      memcpy(saved, rects, sizeof(saved));
      rects[2] += R->kStemColumnW;  // left deck area reaches into the gap
      rects[4] -= R->kStemColumnW;  // right deck area too
      rects[6] += R->kStemColumnW;
      adjusted = true;
    }
  }
  g_origMixerResized(self);
  if (adjusted) memcpy(rects, saved, sizeof(saved));
}

bool PatchCode(uintptr_t addr, const uint8_t* expect, const uint8_t* data, size_t len) {
  if (memcmp(reinterpret_cast<void*>(addr), expect, len) != 0) return false;
  DWORD old;
  if (!VirtualProtect(reinterpret_cast<void*>(addr), len, PAGE_EXECUTE_READWRITE, &old)) return false;
  memcpy(reinterpret_cast<void*>(addr), data, len);
  VirtualProtect(reinterpret_cast<void*>(addr), len, old, &old);
  FlushInstructionCache(GetCurrentProcess(), reinterpret_cast<void*>(addr), len);
  return true;
}

bool InstallLayoutPatch() {
  auto slot = reinterpret_cast<uintptr_t*>(g_base + R->kRvaMixerPanelVtbl) + R->kSlotResized;
  if (*slot != g_base + R->kRvaMixerPanelResized) return false;
  // mov ecx, imm32: the table's gap, and the gap widened by both stem columns.
  uint8_t expect[5] = {0xb9}, wide[5] = {0xb9};
  const int32_t gap = R->kMixerGap2Deck, wideGap = R->kMixerGap2Deck + 2 * R->kStemColumnW;
  memcpy(expect + 1, &gap, 4);
  memcpy(wide + 1, &wideGap, 4);
  if (!PatchCode(g_base + R->kRvaMixerGapImm, expect, wide, sizeof(wide))) return false;
  DWORD old;
  VirtualProtect(slot, sizeof(*slot), PAGE_READWRITE, &old);
  g_origMixerResized = reinterpret_cast<ResizedFn>(*slot);
  *slot = reinterpret_cast<uintptr_t>(&HookMixerResized);
  VirtualProtect(slot, sizeof(*slot), old, &old);
  return true;
}

// ---------------------------------------------------------------- STEM waveform
//
// With "STEM Waveform Display" on, rekordbox builds the scrolling waveform from
// the stems that are not muted: it reads each audible part's PCM and adds them
// up. Two small code patches in that loop make the waveform follow the stem
// knobs too: every part's PCM is scaled by its knob gain before the sum, and the
// per-part path is also taken when nothing is muted but a knob is off 0 dB.
// After a knob change a worker thread renders the deck's waveform tiles again
// and swaps each one in place, so the old picture stays until the new one is
// ready (a mute instead drops every tile and the waveform reloads from scratch).
// Stretches whose stems are not separated yet keep the plain full-mix waveform.

int DeckOfState(void* state) {
  if (!state) return -1;
  std::lock_guard<std::mutex> lk(g_mx);
  for (void* g : g_graphs) {
    void* players[16];
    int n = GraphPlayers(g, players, 16);
    for (int i = 0; i < n && i < kDecks; ++i) {
      void* s = nullptr;
      if (players[i] && SafeRead(static_cast<char*>(players[i]) + R->kIfaceState, &s) && s == state) return i;
    }
  }
  return -1;
}

int DeckOfZoomInner(char* inner) {
  void* state = nullptr;
  return inner && SafeRead(inner + R->kZoomInnerState, &state) ? DeckOfState(state) : -1;
}

bool DeckHasLevels(int d) {
  for (int s = 0; s < kStems; ++s)
    if (g_value[d][s] != R->kIsoUnity) return true;
  return false;
}

bool StemWaveformOn() {
  int v = 0;
  return ReadSettingInt(R->kStemWaveformKey, &v) && v != 0;
}

using StemCountFn = int(__fastcall*)(int mode);
using StemModeFn = int(__fastcall*)();
using PartsReadyFn = bool(__fastcall*)(void* container, int partIndex, int start, int count);

// Gate: true = build this stretch [start, start + count) from the separate parts.
// Only when the deck has a knob off 0 dB and every part is separated there;
// otherwise the full mix keeps the waveform from going blank.
std::atomic<int> g_gateFallbacks{0};  // stretches drawn from the full mix (stems not separated yet)


bool __fastcall WaveNeedsParts(char* inner, int start, int count) {
  int d = DeckOfZoomInner(inner);
  if (d < 0 || !DeckHasLevels(d) || !StemWaveformOn()) return false;
  void* container = nullptr;
  if (!SafeRead(inner + R->kZoomStemContainer, &container) || !container) return false;
  __try {
    int n = reinterpret_cast<StemCountFn>(g_base + R->kRvaStemCount)(reinterpret_cast<StemModeFn>(g_base + R->kRvaStemMode)());
    if (n <= 0) return false;
    for (int p = 1; p <= n; ++p)
      if (!reinterpret_cast<PartsReadyFn>(g_base + R->kRvaStemPartReady)(container, p, start, count)) {
        ++g_gateFallbacks;
        return false;
      }
    return true;
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return false;
  }
}

using ReadPartFn = int(__fastcall*)(void* part, void* buf, int start, int count, bool flag);
bool g_waveLogged[kDecks];

int __fastcall WaveReadPart(void* part, float* buf, int start, int count, uint64_t flag, void** vtbl, uint64_t partIndex, char* inner) {
  int r = reinterpret_cast<ReadPartFn>(vtbl[6])(part, buf, start, count, (flag & 0xff) != 0);
  int d = DeckOfZoomInner(inner);
  int p = int(partIndex & 0xffffffff) - 1;  // PART
  if (d < 0 || count <= 0 || !buf) return r;
  for (int s = 0; s < kStems; ++s) {
    if (g_partId[s] != p) continue;
    float gain = g_gainTable[std::clamp(g_value[d][s], 0, R->kIsoSteps)];
    if (!g_waveLogged[d]) {
      g_waveLogged[d] = true;
      Log("deck %d: STEM waveform follows the stem knobs", d + 1);
    }
    if (gain != 1.0f)
      for (int i = 0; i < count * 4; ++i) buf[i] *= gain;  // frames of 4 floats (L, R, 2 unused)
  }
  return r;
}

// Executable memory within +-2 GB of the exe, for rel32 calls into the stubs.
uint8_t* AllocNear(size_t size) {
  auto nt = reinterpret_cast<IMAGE_NT_HEADERS*>(g_base + reinterpret_cast<IMAGE_DOS_HEADER*>(g_base)->e_lfanew);
  uintptr_t a = (g_base + nt->OptionalHeader.SizeOfImage + 0xffff) & ~uintptr_t(0xffff);
  for (int i = 0; i < 16384; ++i, a += 0x10000)
    if (void* p = VirtualAlloc(reinterpret_cast<void*>(a), size, MEM_RESERVE | MEM_COMMIT, PAGE_EXECUTE_READWRITE))
      return static_cast<uint8_t*>(p);
  return nullptr;
}

struct Asm {
  uint8_t* p;
  void b(std::initializer_list<uint8_t> bytes) { for (uint8_t x : bytes) *p++ = x; }
  void movRaxImm(uintptr_t v) { b({0x48, 0xb8}); memcpy(p, &v, 8); p += 8; }
};

bool InstallWaveformPatch() {
  if (memcmp(reinterpret_cast<void*>(g_base + R->kRvaZoomStemGate), R->kZoomStemGateBytes.p, R->kZoomStemGateBytes.len) != 0 ||
      memcmp(reinterpret_cast<void*>(g_base + R->kRvaZoomPartRead), R->kZoomPartReadBytes.p, R->kZoomPartReadBytes.len) != 0)
    return false;
  uint8_t* mem = AllocNear(4096);
  if (!mem) return false;

  // Gate stub, called in place of "cmp dword [rdi+0Ch],0 / je full_mix":
  // non-empty hidden list -> parts path (return); else ask WaveNeedsParts(r13, ebp = start, ebx = count).
  uint8_t* gate = mem;
  Asm a{gate};
  a.b({0x83, 0x7f, 0x0c, 0x00});        // cmp dword [rdi+0Ch], 0
  a.b({0x75, 0x00});                    // jne ret
  uint8_t* j1 = a.p - 1;
  a.b({0x48, 0x83, 0xec, 0x28});        // sub rsp, 28h
  a.b({0x4c, 0x89, 0xe9});              // mov rcx, r13
  a.b({0x89, 0xea});                    // mov edx, ebp
  a.b({0x41, 0x89, 0xd8});              // mov r8d, ebx
  a.movRaxImm(reinterpret_cast<uintptr_t>(&WaveNeedsParts));
  a.b({0xff, 0xd0});                    // call rax
  a.b({0x48, 0x83, 0xc4, 0x28});        // add rsp, 28h
  a.b({0x84, 0xc0});                    // test al, al
  a.b({0x75, 0x00});                    // jne ret
  uint8_t* j2 = a.p - 1;
  a.b({0x48, 0x83, 0xc4, 0x08});        // add rsp, 8 (drop return address)
  a.movRaxImm(g_base + R->kRvaZoomFullMixPath);
  a.b({0xff, 0xe0});                    // jmp rax
  *j1 = uint8_t(a.p - (j1 + 1));
  *j2 = uint8_t(a.p - (j2 + 1));
  a.b({0xc3});                          // ret

  // Part read stub, called in place of "call [rax+30h] / cmp eax,ebp":
  // WaveReadPart(part, buf, start, count, flag, vtable, rdi = part index, r13 = inner).
  uint8_t* read = a.p;
  a.b({0x48, 0x83, 0xec, 0x48});        // sub rsp, 48h
  a.b({0x4c, 0x8b, 0x54, 0x24, 0x70});  // mov r10, [rsp+70h] (caller's 5th argument)
  a.b({0x4c, 0x89, 0x54, 0x24, 0x20});  // mov [rsp+20h], r10
  a.b({0x48, 0x89, 0x44, 0x24, 0x28});  // mov [rsp+28h], rax
  a.b({0x48, 0x89, 0x7c, 0x24, 0x30});  // mov [rsp+30h], rdi
  a.b({0x4c, 0x89, 0x6c, 0x24, 0x38});  // mov [rsp+38h], r13
  a.movRaxImm(reinterpret_cast<uintptr_t>(&WaveReadPart));
  a.b({0xff, 0xd0});                    // call rax
  a.b({0x48, 0x83, 0xc4, 0x48});        // add rsp, 48h
  a.b({0x3b, 0xc5});                    // cmp eax, ebp
  a.b({0xc3});                          // ret
  FlushInstructionCache(GetCurrentProcess(), mem, 4096);

  auto call5 = [](uintptr_t at, uint8_t* to, uint8_t* out) {
    out[0] = 0xe8;
    int32_t rel = int32_t(reinterpret_cast<intptr_t>(to) - intptr_t(at + 5));
    memcpy(out + 1, &rel, 4);
  };
  uint8_t gatePatch[10];
  call5(g_base + R->kRvaZoomStemGate, gate, gatePatch);
  const uint8_t nop5[5] = {0x0f, 0x1f, 0x44, 0x00, 0x00};
  memcpy(gatePatch + 5, nop5, 5);
  uint8_t readPatch[5];
  call5(g_base + R->kRvaZoomPartRead, read, readPatch);
  return PatchCode(g_base + R->kRvaZoomPartRead, R->kZoomPartReadBytes.p, readPatch, sizeof(readPatch)) &&
         PatchCode(g_base + R->kRvaZoomStemGate, R->kZoomStemGateBytes.p, gatePatch, sizeof(gatePatch));
}

// Re-renders the waveform tiles of decks whose levels changed. Each tile is
// rendered into a new tile object the same way rekordbox's own tile job does it
// (the image keeps the render parameters at R->kImgRenderArg..kImgColor), then swapped into
// the image's tile map under the map lock. Painting takes its own reference to
// every tile, so the old tile stays valid until it is released.
using VoidFn = void(__fastcall*)(void*);
int Children(char* comp, char** out, int max);

using NewFn = void*(__cdecl*)(size_t);
using TileCtorFn = char*(__fastcall*)(char* tile, bool);
using TileInitFn = void(__fastcall*)(char* tile, void* data, void* source, int a, int b, int c, int d);
using TileRenderFn = int(__fastcall*)(char* tile, int index, int a, int b, int c, int flags, const void* color);
using DeleteFn = void(__fastcall*)(void* obj, int flags);

void SpinEnter(void* lock) { reinterpret_cast<VoidFn>(g_base + R->kRvaSpinLockEnter)(lock); }
void SpinExit(void* lock) { InterlockedExchange(static_cast<volatile LONG*>(lock), 0); }

// Drops one reference of a rekordbox ref-counted object (count at obj + refOff).
void Release(char* obj, uint32_t refOff) {
  if (obj && InterlockedDecrement(reinterpret_cast<volatile LONG*>(obj + refOff)) == 0)
    reinterpret_cast<DeleteFn>((*reinterpret_cast<void***>(obj))[0])(obj, 1);
}

// std::map<int, Tile*> node: left +0, parent +8, right +0x10, isnil +0x19, key +0x20, value +0x28
void CollectTileKeys(char* node, int* keys, int* n, int max, int depth) {
  if (depth > 64 || *n >= max || node[0x19]) return;
  CollectTileKeys(*reinterpret_cast<char**>(node), keys, n, max, depth + 1);
  if (*n < max) keys[(*n)++] = *reinterpret_cast<int*>(node + 0x20);
  CollectTileKeys(*reinterpret_cast<char**>(node + 0x10), keys, n, max, depth + 1);
}

char* FindTileNode(char* head, int key) {
  char* n = *reinterpret_cast<char**>(head + 8);
  for (int depth = 0; n && !n[0x19] && depth < 64; ++depth) {
    int k = *reinterpret_cast<int*>(n + 0x20);
    if (k == key) return n;
    n = key < k ? *reinterpret_cast<char**>(n) : *reinterpret_cast<char**>(n + 0x10);
  }
  return nullptr;
}

int TileKeys(char* img, int* keys, int max) {
  int n = 0;
  __try {
    SpinEnter(img + R->kImgTileLock);
    char* head = *reinterpret_cast<char**>(img + R->kImgTiles);
    if (head) CollectTileKeys(*reinterpret_cast<char**>(head + 8), keys, &n, max, 0);
    SpinExit(img + R->kImgTileLock);
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    SpinExit(img + R->kImgTileLock);
  }
  return n;
}

// Renders tile `index` of image `img` into a new tile (one reference held), or null.
char* RenderTile(char* img, int index) {
  __try {
    auto at = [img](uint32_t off) { return *reinterpret_cast<int*>(img + off); };
    auto tile = static_cast<char*>(reinterpret_cast<NewFn>(g_base + R->kRvaOperatorNew)(R->kTileSize));
    if (!tile) return nullptr;
    tile = reinterpret_cast<TileCtorFn>(g_base + R->kRvaTileCtor)(tile, true);
    InterlockedIncrement(reinterpret_cast<volatile LONG*>(tile + R->kTileRef));
    reinterpret_cast<TileInitFn>(g_base + R->kRvaTileInit)(tile, *reinterpret_cast<void**>(img + R->kImgInitData),
                                                            *reinterpret_cast<void**>(img + R->kImgInitSource), at(R->kImgInitArgs),
                                                            at(R->kImgInitArgs + 4), at(R->kImgInitArgs + 8), at(R->kImgInitArgs + 12));
    uint8_t color[12];
    memcpy(color, img + R->kImgColor, sizeof(color));
    int r = reinterpret_cast<TileRenderFn>(g_base + R->kRvaTileRender)(tile, index, at(R->kImgRenderArg), at(R->kImgRenderArgs),
                                                                        at(R->kImgRenderArgs + 4), at(R->kImgRenderArgs + 8), color);
    if (r < 0) {
      Release(tile, R->kTileRef);
      return nullptr;
    }
    return tile;
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return nullptr;
  }
}

// Puts `tile` (its reference passes to the map) in place of tile `index`.
bool SwapTile(char* img, int index, char* tile) {
  char* old = nullptr;
  bool done = false;
  __try {
    SpinEnter(img + R->kImgTileLock);
    char* head = *reinterpret_cast<char**>(img + R->kImgTiles);
    if (char* node = head ? FindTileNode(head, index) : nullptr) {
      old = *reinterpret_cast<char**>(node + 0x28);
      *reinterpret_cast<char**>(node + 0x28) = tile;
      done = true;
    }
    SpinExit(img + R->kImgTileLock);
    Release(done ? old : tile, R->kTileRef);
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    SpinExit(img + R->kImgTileLock);
  }
  return done;
}

// Current image of a waveform widget with one reference held, or null.
char* AcquireImage(char* w, uint32_t field) {
  char* img = nullptr;
  __try {
    SpinEnter(w + R->kWidgetLock);
    if ((*reinterpret_cast<uint32_t*>(w + R->kWidgetFlags) & 1) && (img = *reinterpret_cast<char**>(w + field)) != nullptr)
      InterlockedIncrement(reinterpret_cast<volatile LONG*>(img + R->kImgRef));
    SpinExit(w + R->kWidgetLock);
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    SpinExit(w + R->kWidgetLock);
    img = nullptr;
  }
  return img;
}

int g_waveShown[kDecks][kStems];  // levels the waveform tiles were last rendered with

bool LevelsChanged() {
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s)
      if (g_waveShown[d][s] != g_value[d][s]) return true;
  return false;
}

// Re-renders the tiles of `img` with index in [lo, hi] (inside == true) or
// outside it (inside == false). Stops early when the levels move again.
int RerenderTiles(char* img, int lo, int hi, bool inside) {
  int keys[512];
  int n = TileKeys(img, keys, 512);
  int swapped = 0;
  for (int i = 0; i < n; ++i) {
    if ((keys[i] >= lo && keys[i] <= hi) != inside) continue;
    if (!inside && LevelsChanged()) break;
    if (char* tile = RenderTile(img, keys[i])) swapped += SwapTile(img, keys[i], tile);
  }
  return swapped;
}

void CollectWaveWidgets(char* comp, int depth, std::vector<char*>* out) {
  if (depth > 40) return;
  uintptr_t vt = 0;
  if (SafeRead(comp, &vt) && vt == g_base + R->kRvaWaveWidgetCompVtbl) out->push_back(comp - R->kWaveWidgetComp);
  std::vector<char*> kids(512);
  kids.resize(Children(comp, kids.data(), int(kids.size())));
  for (char* k : kids) CollectWaveWidgets(k, depth + 1, out);
}

int DeckOfWaveWidget(char* w, char** innerOut = nullptr) {
  char* data = nullptr;
  uintptr_t vt = 0;
  char* inner = nullptr;
  if (innerOut) *innerOut = nullptr;
  if (!SafeRead(w + R->kWidgetWaveData, &data) || !data || !SafeRead(data, &vt) || vt != g_base + R->kRvaWaveDataZoomVtbl ||
      !SafeRead(data + R->kWaveDataZoomInner, &inner))
    return -1;
  if (innerOut) *innerOut = inner;
  return DeckOfZoomInner(inner);
}

// The zoom worker keeps the computed waveform and only starts over when its
// "hidden parts" list differs from the last call; a stored count of -1 never
// matches, so the next tile request recomputes with the new levels.
void InvalidateZoomCache(char* inner) {
  __try {
    InterlockedExchange(reinterpret_cast<volatile LONG*>(inner + R->kZoomHiddenCount), -1);
  } __except (EXCEPTION_EXECUTE_HANDLER) {
  }
}

UINT g_wmWave = 0;
WNDPROC g_ownerProc = nullptr;
HANDLE g_waveEvent = nullptr;

using TileRangeFn = int(__fastcall*)(int pos, int length, int width, int tileWidth, int* range, bool flag);

// Tile indices the widget shows now (as the painter computes them), widened a bit.
bool VisibleTiles(char* w, int* lo, int* hi) {
  __try {
    auto at = [w](uint32_t off) { return *reinterpret_cast<int*>(w + off); };
    int range[2] = {0, -1};
    if (at(R->kWidgetTileWidth) <= 0) return false;
    reinterpret_cast<TileRangeFn>(g_base + R->kRvaVisibleTiles)(at(R->kWidgetViewPos), at(R->kWidgetViewLength), at(R->kWidgetViewWidth),
                                                                 at(R->kWidgetTileWidth), range, false);
    *lo = range[0] - 2;
    *hi = range[1] + 2;
    return *hi >= *lo;
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return false;
  }
}

void PostRepaint(char* w, int lo, int hi) {
  PostMessageW(g_owner, g_wmWave, WPARAM(uint32_t(lo)) | WPARAM(uint32_t(hi)) << 32, reinterpret_cast<LPARAM>(w));
}

// Visible tiles first (and shown right away), then the rest unless the levels
// move again meanwhile; `visibleOnly` skips the rest.
void RefreshWaveforms(unsigned mask, bool visibleOnly) {
  auto peer = reinterpret_cast<char*>(GetWindowLongPtrW(g_owner, R->kPeerFromHwnd));
  char* top = nullptr;
  if (!peer || !SafeRead(peer + R->kPeerComponent, &top) || !top) return;
  std::vector<char*> widgets;
  CollectWaveWidgets(top, 0, &widgets);
  struct Job { char* w; char* img; int lo, hi; };
  std::vector<Job> jobs;
  for (char* w : widgets) {
    char* inner = nullptr;
    int d = DeckOfWaveWidget(w, &inner);
    if (d < 0 || !(mask >> d & 1)) continue;
    InvalidateZoomCache(inner);
    int lo = INT_MIN, hi = INT_MAX;
    VisibleTiles(w, &lo, &hi);
    for (uint32_t field : {R->kWidgetImage, R->kWidgetImage2})
      if (char* img = AcquireImage(w, field)) {
        if (RerenderTiles(img, lo, hi, true)) PostRepaint(w, lo, hi);
        jobs.push_back({w, img, lo, hi});
      }
  }
  for (const Job& j : jobs) {
    if (!visibleOnly && !LevelsChanged() && RerenderTiles(j.img, j.lo, j.hi, false)) PostRepaint(j.w, INT_MIN, INT_MAX);
    Release(j.img, R->kImgRef);
  }
}

DWORD WINAPI WaveThread(void*) {
  bool pending = false;  // some stretches still show the full mix
  for (;;) {
    // While stems are still being separated (e.g. during playback), redraw once
    // a second so newly separated stretches pick up the knob levels too.
    unsigned forced = 0;
    if (WaitForSingleObject(g_waveEvent, pending ? 1000 : INFINITE) == WAIT_TIMEOUT)
      for (int d = 0; d < kDecks; ++d)
        if (DeckHasLevels(d)) forced |= 1u << d;
    pending = false;
    for (;;) {  // until the tiles match the current levels
      unsigned mask = forced, forced0 = forced;  // a timed refresh only needs the visible tiles
      forced = 0;
      for (int d = 0; d < kDecks; ++d)
        for (int s = 0; s < kStems; ++s)
          if (g_waveShown[d][s] != g_value[d][s]) {
            g_waveShown[d][s] = g_value[d][s];
            mask |= 1u << d;
          }
      if (!mask) break;
      g_gateFallbacks = 0;
      RefreshWaveforms(mask, mask == forced0);
      pending = g_gateFallbacks > 0;
    }
  }
}

// The painter keeps one texture slot per tile index (std::map at widget + R->kWidgetTextureSlots)
// and uploads a tile only when the slot's recorded size differs; -1 forces it.
void InvalidateTextureSlots(char* node, int lo, int hi, int depth) {
  if (depth > 64 || node[0x19]) return;
  int key = *reinterpret_cast<int*>(node + 0x20);
  if (key > lo) InvalidateTextureSlots(*reinterpret_cast<char**>(node), lo, hi, depth + 1);
  if (key >= lo && key <= hi)
    if (char* slot = *reinterpret_cast<char**>(node + 0x28))
      InterlockedExchange(reinterpret_cast<volatile LONG*>(slot + R->kTextureSlotWidth), -1);
  if (key < hi) InvalidateTextureSlots(*reinterpret_cast<char**>(node + 0x10), lo, hi, depth + 1);
}

// Message thread: show the swapped tiles of a widget.
void RepaintWidget(char* w, int lo, int hi) {
  __try {
    if (char* head = *reinterpret_cast<char**>(w + R->kWidgetTextureSlots))
      InvalidateTextureSlots(*reinterpret_cast<char**>(head + 8), lo, hi, 0);
    char* upd = w + R->kWidgetUpdater;
    reinterpret_cast<VoidFn>((*reinterpret_cast<void***>(upd))[5])(upd);
  } __except (EXCEPTION_EXECUTE_HANDLER) {
  }
}

// ---------------------------------------------------------------- watch folders
//
// [Import] WatchFolder1..9 in StemMixer.ini: audio files that appear in these
// folders (subfolders included) are added to the rekordbox collection the same
// way File > Import > Import Folder does it, so rekordbox's own duplicate check
// and auto analysis apply. A file is imported once it is complete: its size has
// not changed for one poll and nothing has it open for writing.

using StringFromWideFn = void(__fastcall*)(void* str, const wchar_t* text);
using ImporterFn = void*(__fastcall*)();
using ImportPathsFn = int(__fastcall*)(void* importer, void* paths, uint32_t playlistId, bool b, bool c);
using SettingsFn = void*(__fastcall*)();
using ProtectedFn = bool(__fastcall*)(void* settings);

UINT g_wmImport = 0;
std::vector<std::wstring> g_watchDirs;
std::wstring g_importPlaylist;  // [Import] Playlist: name of the playlist new tracks go to
DWORD g_watchIntervalMs = 5000;

bool LibraryProtected() {
  __try {
    void* settings = reinterpret_cast<SettingsFn>(g_base + R->kRvaAppSettings)();
    return settings && reinterpret_cast<ProtectedFn>(g_base + R->kRvaLibraryProtected)(settings);
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return true;
  }
}

// Runs a query on rekordbox's main database (master.db) and returns the integer
// value of `column` in the first row, or -1. juce::var rows; message thread only.
using DbQueryFn = int(__fastcall*)(void* db, void* sql, void* rows);
using VarIndexFn = void*(__fastcall*)(void* var, int index);
using VarPropFn = void*(__fastcall*)(void* var, const char* name);
using VarToStringFn = void*(__fastcall*)(void* var, void* out);
using VarCountFn = int(__fastcall*)(void* var);

// Parsed from the juce::String's own UTF-8 text (a juce::String is one
// CharPointer_UTF8, so the object is the char pointer) instead of
// juce::String::getIntValue, which saturates at INT_MAX: rekordbox 7's IDs are
// unsigned 32-bit ("PlaylistID = %lu"), e.g. 3011791867 came back as 2147483647
// and the import went to a playlist that does not exist.
long long QueryFirstInt(void* sql, const char* column) {
  long long result = -1;
  alignas(16) uint8_t rows[16] = {};
  __try {
    reinterpret_cast<VoidFn>(g_base + R->kRvaVarInit)(rows);
    if (reinterpret_cast<DbQueryFn>(g_base + R->kRvaDbQuery)(reinterpret_cast<void*>(g_base + R->kRvaMainDb), sql, rows) == 0 &&
        reinterpret_cast<VarCountFn>(g_base + R->kRvaVarCount)(rows) > 0) {
      void* row = reinterpret_cast<VarIndexFn>(g_base + R->kRvaVarIndex)(rows, 0);
      void* value = reinterpret_cast<VarPropFn>(g_base + R->kRvaVarProperty)(row, column);
      void* text = nullptr;
      reinterpret_cast<VarToStringFn>(g_base + R->kRvaVarToString)(value, &text);
      const char* digits = static_cast<const char*>(text);
      result = digits && *digits ? _strtoi64(digits, nullptr, 10) : -1;
      reinterpret_cast<VoidFn>(g_base + R->kRvaStringDtor)(&text);
    }
    reinterpret_cast<VoidFn>(g_base + R->kRvaVarDtor)(rows);
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return -1;
  }
  return result;
}

bool MakeJuceString(void** out, const wchar_t* text);
void FreeJuceString(void** s);

// ID of the first normal (not folder, not intelligent) playlist called `name`
// (1 .. 0xffffffff), or -1.
long long PlaylistIdByName(const std::wstring& name) {
  std::wstring quoted;
  for (wchar_t c : name) quoted += c == L'\x27' ? std::wstring(L"''") : std::wstring(1, c);  // SQL-escape single quotes
  std::wstring sql = L"select ID from djmdPlaylist where rb_local_deleted = 0 and Attribute = 0 and Name = '" + quoted + L"' order by Seq";
  void* str = nullptr;
  if (!MakeJuceString(&str, sql.c_str())) return -1;
  long long id = QueryFirstInt(&str, "ID");
  FreeJuceString(&str);
  return id > 0 && id <= 0xffffffffLL ? id : -1;
}

// ---------------------------------------------------------------- quiet imports
//
// [Import] HideProgress=1 (default): rekordbox's "Preparing..." window and its import progress
// window do not show for StemMixer's own imports (watch folders, LEDroom's request playlist), so
// a track arriving mid-set doesn't pop a window over the decks. Seen live on 7.2.20 (Windows
// EnumWindows during a request ADD): both are top-level JUCE windows (class "JUCE_...") of
// 350 px width - "Preparing..." 350x158, then an untitled one up to 350x194 - each with four
// 14 px drop-shadow strips and 1x1 helper windows, all gone within about a second. rekordbox's
// own imports (File > Import, drag and drop) are not touched: only windows shown while
// CallImport runs, or within kQuietTailMs after it, go invisible. One still open
// after kQuietMaxMs is shown again: it may be a question that must not wait unseen.

constexpr ULONGLONG kQuietTailMs = 3000;   // windows that open right after the call returns
constexpr ULONGLONG kQuietMaxMs = 8000;    // longer than the import takes
bool g_quietImports = true;
std::atomic<ULONGLONG> g_quietUntil{0};
std::mutex g_quietMx;

// How a window was taken out of sight, so CheckQuietHidden can undo it.
enum class Quiet { Parked, Hidden };
struct QuietWindow {
  HWND h;
  ULONGLONG at;
  Quiet how;
  POINT home;     // where rekordbox put it (Parked)
  int reparks;    // rekordbox moved it back this often
};
constexpr int kParkXY = -32000;  // off every monitor
constexpr int kMaxReparks = 20;
std::vector<QuietWindow> g_quietWindows;
std::atomic<int> g_quietCount{0};

// rekordbox's message thread (the window's own): synchronous, so it is never drawn in place.
void Park(HWND h) {
  SetWindowPos(h, nullptr, kParkXY, kParkXY, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
}

// rekordbox's message thread, inside the ShowWindow that shows `h` (WINEVENT_INCONTEXT:
// synchronous), so the window is out of sight before it is ever drawn.
// The dialogs must stay "shown": hiding "Preparing..." ends rekordbox's modal loop and cancels
// the import (7.2.20: every ADD returned -1 with SWP_HIDEWINDOW), and they are layered windows
// drawn with UpdateLayeredWindow, so their alpha can't be set from outside (7.2.20 log: "is
// layered"). So a dialog is moved off screen instead (QuietMoveHook keeps it there); only the
// drop-shadow strips and 1x1 helpers, which no loop waits on, are hidden.
void CALLBACK QuietShowHook(HWINEVENTHOOK, DWORD, HWND h, LONG obj, LONG, DWORD, DWORD) {
  if (obj != OBJID_WINDOW || !h || GetTickCount64() > g_quietUntil.load()) return;
  if (h == g_owner || GetAncestor(h, GA_ROOT) != h) return;
  wchar_t cls[64] = {};
  if (!GetClassNameW(h, cls, 64) || wcsncmp(cls, L"JUCE_", 5) != 0) return;
  // the import windows only: "Preparing..." or untitled; a titled window may be a question
  wchar_t title[64] = {};
  GetWindowTextW(h, title, 64);
  if (title[0] && wcscmp(title, L"Preparing...") != 0) return;
  RECT r;
  if (!GetWindowRect(h, &r) || r.left == kParkXY) return;
  int w = r.right - r.left, ht = r.bottom - r.top;
  if (w > 400 || ht > 260) return;
  QuietWindow q{h, GetTickCount64(), Quiet::Parked, {r.left, r.top}, 0};
  if (!title[0] && (w <= 20 || ht <= 20)) {
    q.how = Quiet::Hidden;  // a shadow strip or a helper
    SetWindowPos(h, nullptr, 0, 0, 0, 0, SWP_HIDEWINDOW | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
  } else {
    Park(h);
  }
  std::lock_guard<std::mutex> lock(g_quietMx);
  g_quietWindows.push_back(q);
  g_quietCount = int(g_quietWindows.size());
}

// rekordbox moved a parked dialog (it re-centres one that changes size): park it again.
void CALLBACK QuietMoveHook(HWINEVENTHOOK, DWORD, HWND h, LONG obj, LONG, DWORD, DWORD) {
  if (obj != OBJID_WINDOW || !h || !g_quietCount.load()) return;
  RECT r;
  if (!GetWindowRect(h, &r) || r.left == kParkXY) return;  // ours (Park) lands here too
  bool again = false;
  {
    std::lock_guard<std::mutex> lock(g_quietMx);
    for (QuietWindow& q : g_quietWindows)
      if (q.h == h && q.how == Quiet::Parked && q.reparks < kMaxReparks) {
        q.home = {r.left, r.top};
        ++q.reparks;
        again = true;
      }
  }
  if (again) Park(h);  // outside the lock: Park fires this hook again
}

void StartQuietImports() {
  g_quietImports = GetPrivateProfileIntW(L"Import", L"HideProgress", 1, g_iniPath) != 0;
  if (!g_quietImports) return;
  DWORD pid = GetCurrentProcessId();
  if (!SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_SHOW, g_self, QuietShowHook, pid, 0, WINEVENT_INCONTEXT) ||
      !SetWinEventHook(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, g_self, QuietMoveHook, pid, 0,
                       WINEVENT_INCONTEXT)) {
    Log("quiet imports: SetWinEventHook failed (%lu) - import windows will show", GetLastError());
    g_quietImports = false;
    return;
  }
  Log("quiet imports: on (rekordbox's import windows kept out of sight for StemMixer's own imports)");
}

// Panel timer (UI thread): forget closed windows, bring back what stayed open too long.
void CheckQuietHidden() {
  if (!g_quietCount.load()) return;
  std::lock_guard<std::mutex> lock(g_quietMx);
  ULONGLONG now = GetTickCount64();
  auto done = std::remove_if(g_quietWindows.begin(), g_quietWindows.end(), [&](const QuietWindow& q) {
    if (!IsWindow(q.h)) return true;
    if (now - q.at < kQuietMaxMs) return false;
    if (q.how == Quiet::Hidden) ShowWindowAsync(q.h, SW_SHOWNA);
    else
      SetWindowPos(q.h, nullptr, q.home.x, q.home.y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
    Log("quiet imports: window %p still open after %llu ms - shown again", static_cast<void*>(q.h), kQuietMaxMs);
    return true;
  });
  g_quietWindows.erase(done, g_quietWindows.end());
  g_quietCount = int(g_quietWindows.size());
}

// paths: juce::String[n] already constructed. Returns rekordbox's result, or INT_MIN on a crash.
// playlistId: 0 = collection only. rekordbox keeps it as a dword (7.2.20
// 0x1fbf917: mov dword ptr [rax - 0x44], r8d), so it goes in r8d unsigned.
int CallImportRaw(void** strings, int n, uint32_t playlistId) {
  __try {
    struct { void** data; int allocated; int used; } array{strings, n, n};  // juce::StringArray
    void* importer = reinterpret_cast<ImporterFn>(g_base + R->kRvaImporter)();
    if (!importer) return INT_MIN;
    return reinterpret_cast<ImportPathsFn>(g_base + R->kRvaImportPaths)(importer, &array, playlistId, false, false);
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return INT_MIN;
  }
}

// CallImportRaw with rekordbox's import windows hidden (see "quiet imports").
int CallImport(void** strings, int n, uint32_t playlistId) {
  if (g_quietImports) g_quietUntil = GetTickCount64() + kQuietMaxMs;
  int r = CallImportRaw(strings, n, playlistId);
  if (g_quietImports) g_quietUntil = GetTickCount64() + kQuietTailMs;
  return r;
}

bool MakeJuceString(void** out, const wchar_t* text) {
  __try {
    reinterpret_cast<StringFromWideFn>(g_base + R->kRvaStringFromWide)(out, text);
    return true;
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return false;
  }
}

void FreeJuceString(void** s) {
  __try {
    reinterpret_cast<VoidFn>(g_base + R->kRvaStringDtor)(s);
  } __except (EXCEPTION_EXECUTE_HANDLER) {
  }
}

long long QueryInt(const std::wstring& sql, const char* column);

// Message thread. A track already in the playlist must not reach the importer: rekordbox
// then opens a modal "There are duplicates being added to the playlist - Add / Skip"
// dialog, which blocks the message thread (and every later command) until someone clicks
// it. master.db's FolderPath uses '/'.
bool InPlaylist(const std::wstring& path, long long playlistId) {
  std::wstring quotedPath;
  for (wchar_t c : path) quotedPath += c == L'\x27' ? std::wstring(L"''") : std::wstring(1, c == L'\\' ? L'/' : c);
  // collate nocase: Windows paths may come in another case than rekordbox stored them.
  // shortcut: nocase folds ASCII only (Ü vs ü still differ), upgrade if such a path ever shows the dialog
  long long content = QueryInt(
      L"select ID from djmdContent where rb_local_deleted = 0 and FolderPath = '" + quotedPath + L"' collate nocase", "ID");
  if (content <= 0) return false;
  return QueryInt(L"select count(ID) as n from djmdSongPlaylist where rb_local_deleted = 0 and PlaylistID = '" +
                      std::to_wstring(playlistId) + L"' and ContentID = '" + std::to_wstring(content) + L"'",
                  "n") > 0;
}

// Message thread. Returns false when rekordbox refused (Library Protection on
// or a crash in the call); the watcher then retries on its next poll.
bool ImportFiles(const std::vector<std::wstring>& paths) {
  if (paths.empty()) return true;
  if (LibraryProtected()) {
    Log("watch folder: %zu new file(s) waiting - Library Protection is on", paths.size());
    return false;
  }
  uint32_t playlist = 0;  // 0 = collection only
  if (!g_importPlaylist.empty()) {
    long long id = PlaylistIdByName(g_importPlaylist);
    if (id < 0) Log("watch folder: playlist '%ls' not found - importing into the collection only", g_importPlaylist.c_str());
    else playlist = uint32_t(id);
  }
  std::vector<void*> strings(paths.size(), nullptr);
  int n = 0;
  for (const std::wstring& p : paths)
    if (!(playlist && InPlaylist(p, playlist)) && MakeJuceString(&strings[n], p.c_str())) ++n;
  if (!n) return true;
  int r = CallImport(strings.data(), n, playlist);
  for (int i = 0; i < n; ++i) FreeJuceString(&strings[i]);
  Log("watch folder: imported %d file(s) into %s %u, rekordbox returned %d", n, playlist ? "playlist" : "collection", playlist, r);
  for (const std::wstring& p : paths) {
    char utf8[1024];
    if (WideCharToMultiByte(CP_UTF8, 0, p.c_str(), -1, utf8, sizeof(utf8), nullptr, nullptr)) Log("  %s", utf8);
  }
  return r != INT_MIN;
}

bool IsAudioFile(const wchar_t* name) {
  const wchar_t* dot = wcsrchr(name, L'.');
  if (!dot) return false;
  static const wchar_t* kExt[] = {L".mp3", L".m4a", L".aac", L".mp4", L".wav", L".aif", L".aiff", L".flac", L".alac", L".ogg"};
  for (const wchar_t* e : kExt)
    if (_wcsicmp(dot, e) == 0) return true;
  return false;
}

struct SeenFile {
  ULONGLONG size;
  ULONGLONG stamp;  // newest of creation / last write time (copies keep the write time)
  int stablePolls;
  bool imported;
  bool appeared;  // showed up while rekordbox was running (a moved file keeps old time stamps)
};

void ScanFolder(const std::wstring& dir, std::map<std::wstring, SeenFile>* out, int depth) {
  if (depth > 16) return;
  WIN32_FIND_DATAW fd;
  HANDLE h = FindFirstFileW((dir + L"\\*").c_str(), &fd);
  if (h == INVALID_HANDLE_VALUE) return;
  do {
    if (fd.cFileName[0] == L'.' && (!fd.cFileName[1] || (fd.cFileName[1] == L'.' && !fd.cFileName[2]))) continue;
    std::wstring path = dir + L"\\" + fd.cFileName;
    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
      if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) ScanFolder(path, out, depth + 1);
      continue;
    }
    if (!IsAudioFile(fd.cFileName)) continue;
    auto ft = [](const FILETIME& t) { return (ULONGLONG(t.dwHighDateTime) << 32) | t.dwLowDateTime; };
    SeenFile f{};
    f.size = (ULONGLONG(fd.nFileSizeHigh) << 32) | fd.nFileSizeLow;
    f.stamp = std::max(ft(fd.ftCreationTime), ft(fd.ftLastWriteTime));
    (*out)[path] = f;
  } while (FindNextFileW(h, &fd));
  FindClose(h);
}

bool FileComplete(const std::wstring& path) {
  // Fails while a copy or download still has the file open for writing.
  HANDLE h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
  if (h == INVALID_HANDLE_VALUE) return false;
  CloseHandle(h);
  return true;
}

ULONGLONG ReadLastImport() {
  wchar_t buf[32];
  GetPrivateProfileStringW(L"Import", L"LastImport", L"", buf, 32, g_iniPath);
  return wcstoull(buf, nullptr, 10);
}

void SaveLastImport(ULONGLONG stamp) {
  wchar_t buf[32];
  swprintf(buf, 32, L"%llu", stamp);
  WritePrivateProfileStringW(L"Import", L"LastImport", buf, g_iniPath);
}

std::mutex g_importMx;
std::vector<std::wstring> g_importQueue;  // waiting for the message thread
std::atomic<bool> g_importBusy{false};
std::atomic<bool> g_importRefused{false};

DWORD WINAPI WatchThread(void*) {
  // Files newer than the last import are new; on the very first run everything
  // in the folders counts as new (rekordbox skips tracks it already has).
  ULONGLONG last = ReadLastImport();
  std::map<std::wstring, SeenFile> known;
  bool first = true;
  for (;;) {
    std::map<std::wstring, SeenFile> now;
    for (const std::wstring& d : g_watchDirs) ScanFolder(d, &now, 0);
    std::vector<std::wstring> ready;
    ULONGLONG newest = last;
    for (auto& [path, f] : now) {
      auto it = known.find(path);
      if (it != known.end()) {
        f.imported = it->second.imported;
        f.appeared = it->second.appeared;
        f.stablePolls = it->second.size == f.size ? it->second.stablePolls + 1 : 0;
      } else {
        f.appeared = !first;
      }
      if (f.imported || (f.stamp <= last && !f.appeared)) continue;
      if (f.stablePolls < 1 || f.size == 0 || !FileComplete(path)) continue;
      ready.push_back(path);
      newest = std::max(newest, f.stamp);
    }
    if (!ready.empty() && !g_importBusy) {
      {
        std::lock_guard<std::mutex> lk(g_importMx);
        g_importQueue = ready;
      }
      g_importBusy = true;
      g_importRefused = false;
      PostMessageW(g_owner, g_wmImport, 0, 0);
      for (int t = 0; g_importBusy && t < 1200; ++t) Sleep(100);  // the import runs on the message thread
      if (g_importBusy) {
        Log("watch folder: rekordbox did not take the import within 2 minutes");
        g_importBusy = false;
        g_importRefused = true;
      }
      if (!g_importRefused) {
        for (const std::wstring& p : ready) now[p].imported = true;
        last = newest;
        SaveLastImport(last);
      }
    }
    known.swap(now);
    first = false;
    Sleep(g_watchIntervalMs);
  }
}

// wParam 1 of the import message: only resolve the configured playlist and log
// it, so a wrong [Import] Playlist shows up at startup rather than at the first import.
long long QueryInt(const std::wstring& sql, const char* column) {
  void* str = nullptr;
  if (!MakeJuceString(&str, sql.c_str())) return -1;
  long long v = QueryFirstInt(&str, column);
  FreeJuceString(&str);
  return v;
}

void LogImportPlaylist() {
  if (g_importPlaylist.empty()) return;
  long long id = PlaylistIdByName(g_importPlaylist);
  if (id >= 0) {
    Log("watch folder: playlist '%ls' has ID %lld", g_importPlaylist.c_str(), id);
    return;
  }
  // Tell a missing playlist apart from one of another kind or a failing query.
  std::wstring quoted;
  for (wchar_t c : g_importPlaylist) quoted += c == L'\x27' ? std::wstring(L"''") : std::wstring(1, c);
  long long all = QueryInt(L"select count(ID) as n from djmdPlaylist where rb_local_deleted = 0", "n");
  long long named = QueryInt(L"select count(ID) as n from djmdPlaylist where rb_local_deleted = 0 and Name = '" + quoted + L"'", "n");
  long long attr = QueryInt(L"select Attribute from djmdPlaylist where rb_local_deleted = 0 and Name = '" + quoted + L"'", "Attribute");
  long long rawId = QueryInt(L"select ID from djmdPlaylist where rb_local_deleted = 0 and Name = '" + quoted + L"'", "ID");
  Log("watch folder: playlist '%ls' not usable - %lld playlists, %lld with that name, Attribute %lld, ID %lld; new tracks go to the collection only",
      g_importPlaylist.c_str(), all, named, attr, rawId);
}

void HandleImportMessage() {
  std::vector<std::wstring> paths;
  {
    std::lock_guard<std::mutex> lk(g_importMx);
    paths.swap(g_importQueue);
  }
  g_importRefused = !ImportFiles(paths);
  g_importBusy = false;
}

// StemMixer.ini is UTF-8 without a BOM, which GetPrivateProfileStringW reads as the ANSI
// code page: back to the file's bytes, then read as UTF-8. Anything else stays as it is.
std::wstring FromUtf8Ini(const wchar_t* text) {
  char bytes[1024];
  wchar_t out[1024];
  BOOL lossy = FALSE;
  if (!WideCharToMultiByte(CP_ACP, WC_NO_BEST_FIT_CHARS, text, -1, bytes, sizeof(bytes), nullptr, &lossy) || lossy) return text;
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, bytes, -1, out, 1024)) return text;
  return out;
}

void StartWatchFolders() {
  for (int i = 1; i <= 9; ++i) {
    wchar_t key[16], dir[MAX_PATH];
    swprintf(key, 16, L"WatchFolder%d", i);
    GetPrivateProfileStringW(L"Import", key, L"", dir, MAX_PATH, g_iniPath);
    size_t n = wcslen(dir);
    while (n && (dir[n - 1] == L'\\' || dir[n - 1] == L'/' || dir[n - 1] == L' ')) dir[--n] = 0;
    if (!n) continue;
    wcscpy_s(dir, FromUtf8Ini(dir).c_str());  // never longer than the bytes it was read from
    DWORD attr = GetFileAttributesW(dir);
    if (attr == INVALID_FILE_ATTRIBUTES || !(attr & FILE_ATTRIBUTE_DIRECTORY)) {
      Log("watch folder %ls not found - skipped", dir);
      continue;
    }
    g_watchDirs.push_back(dir);
    Log("watching %ls for new tracks", dir);
  }
  if (g_watchDirs.empty()) return;
  wchar_t pl[256];
  GetPrivateProfileStringW(L"Import", L"Playlist", L"", pl, 256, g_iniPath);
  g_importPlaylist = FromUtf8Ini(pl);
  if (!g_importPlaylist.empty()) Log("new tracks go to playlist '%ls'", g_importPlaylist.c_str());
  if (!g_ownerProc) {
    Log("watch folders disabled: main window subclass missing");
    return;
  }
  g_watchIntervalMs = DWORD(std::clamp(int(GetPrivateProfileIntW(L"Import", L"IntervalSeconds", 5, g_iniPath)), 1, 3600)) * 1000u;
  g_wmImport = RegisterWindowMessageW(L"StemMixerWatchImport");
  CloseHandle(CreateThread(nullptr, 0, WatchThread, nullptr, 0, nullptr));
}

// ---------------------------------------------------------------- request playlist (command pipe)
//
// [Requests] Pipe=1 (default): \\.\pipe\StemMixerRequests takes line commands
// from a local process (LEDroom's party song requests) and runs them on
// rekordbox's message thread through rekordbox's own import - the same call as
// the watch folders - so rekordbox writes master.db, refreshes its browser and
// keeps its sync columns itself; nothing outside the process touches the db.
// One UTF-8 line in, one line out:
//   PING                          -> OK StemMixer <table version>
//   ADD <playlist>\t<file path>   -> OK <playlist id> <import result>  |  ERR <reason>
// ADD imports the file (rekordbox skips a track it already has) into the first
// normal playlist with that name. Creating, removing from and reordering
// playlists need rekordbox functions that are not in the offset tables yet
// (plan ../.hermes/plans/2026-12-01_request-playlist.md).

UINT g_wmRequest = 0;

struct RequestJob {
  std::wstring playlist, path;
  std::string reply;
  HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  ~RequestJob() {
    if (done) CloseHandle(done);
  }
};

std::wstring FromUtf8(const std::string& s) {
  if (s.empty()) return {};
  int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), int(s.size()), nullptr, 0);
  if (n <= 0) return {};
  std::wstring w(size_t(n), L'\0');
  MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), int(s.size()), w.data(), n);
  return w;
}

// Message thread (rekordbox's db and importer are single-threaded).
std::string RunAddToPlaylist(const std::wstring& playlist, const std::wstring& path) {
  if (LibraryProtected()) return "ERR library protection is on";
  long long id = PlaylistIdByName(playlist);
  if (id < 0) return "ERR playlist not found";
  if (InPlaylist(path, id)) {
    char out[80];
    sprintf_s(out, "OK %lld already", id);
    return out;
  }
  void* str = nullptr;
  if (!MakeJuceString(&str, path.c_str())) return "ERR string conversion failed";
  int r = CallImport(&str, 1, uint32_t(id));
  FreeJuceString(&str);
  if (r == INT_MIN) return "ERR rekordbox import failed";
  char utf8[1024] = {};
  WideCharToMultiByte(CP_UTF8, 0, path.c_str(), -1, utf8, sizeof(utf8) - 1, nullptr, nullptr);
  // 0 = added; -1 = rekordbox ended the import without adding (7.2.20: its progress window went away)
  if (r < 0) {
    Log("requests: NOT added to playlist '%ls' (%lld), rekordbox returned %d: %s", playlist.c_str(), id, r, utf8);
    char err[64];
    sprintf_s(err, "ERR rekordbox did not add it (%d)", r);
    return err;
  }
  Log("requests: added to playlist '%ls' (%lld), rekordbox returned %d: %s", playlist.c_str(), id, r, utf8);
  char out[64];
  sprintf_s(out, "OK %lld %d", id, r);
  return out;
}

void HandleRequestMessage(LPARAM l) {
  std::unique_ptr<std::shared_ptr<RequestJob>> holder(reinterpret_cast<std::shared_ptr<RequestJob>*>(l));
  RequestJob& job = **holder;
  job.reply = RunAddToPlaylist(job.playlist, job.path);
  SetEvent(job.done);
}

// One command line -> one reply line (pipe thread).
std::string RunRequestLine(const std::string& line) {
  if (line == "PING") return std::string("OK StemMixer ") + R->versionName;
  if (line.rfind("ADD ", 0) != 0) return "ERR unknown command";
  size_t tab = line.find('\t', 4);
  if (tab == std::string::npos) return "ERR usage: ADD <playlist>\\t<file path>";
  auto job = std::make_shared<RequestJob>();
  job->playlist = FromUtf8(line.substr(4, tab - 4));
  job->path = FromUtf8(line.substr(tab + 1));
  if (!job->done) return "ERR no event";
  if (job->playlist.empty() || job->path.empty()) return "ERR usage: ADD <playlist>\\t<file path>";
  // master.db's FolderPath (what LEDroom sends for collection tracks) uses '/';
  // hand rekordbox the native form, the same one File > Import produces
  std::replace(job->path.begin(), job->path.end(), L'/', L'\\');
  // here, not on the message thread: a sleeping or missing drive would freeze rekordbox
  DWORD attr = GetFileAttributesW(job->path.c_str());
  if (attr == INVALID_FILE_ATTRIBUTES || (attr & FILE_ATTRIBUTE_DIRECTORY)) return "ERR file not found";
  if (!IsAudioFile(job->path.c_str())) return "ERR not an audio file";
  auto* holder = new std::shared_ptr<RequestJob>(job);
  if (!g_owner || !PostMessageW(g_owner, g_wmRequest, 0, reinterpret_cast<LPARAM>(holder))) {
    delete holder;
    return "ERR rekordbox window not ready";
  }
  // the job outlives a timeout: the message thread still holds its own reference
  if (WaitForSingleObject(job->done, 60000) != WAIT_OBJECT_0) return "ERR rekordbox did not answer within 60 s";
  return job->reply;
}

// One connected client: lines in, replies out, until it disconnects.
DWORD WINAPI RequestClientThread(void* arg) {
  HANDLE pipe = arg;
  std::string line;
  bool tooLong = false;
  char buf[1024];
  DWORD got = 0;
  while (ReadFile(pipe, buf, sizeof(buf), &got, nullptr) && got) {
    for (DWORD i = 0; i < got; ++i) {
      if (buf[i] == '\r') continue;
      if (buf[i] != '\n') {
        if (line.size() < 4096) line += buf[i];
        else tooLong = true;
        continue;
      }
      std::string reply = tooLong ? std::string("ERR line too long") : RunRequestLine(line);
      line.clear();
      tooLong = false;
      reply += '\n';
      DWORD put = 0;
      WriteFile(pipe, reply.data(), DWORD(reply.size()), &put, nullptr);
    }
  }
  DisconnectNamedPipe(pipe);
  CloseHandle(pipe);
  return 0;
}

// Each client gets its own thread and the next pipe instance listens at once:
// with one instance a second client (LEDroom's status PING next to an ADD) found
// no pipe in the gap and gave up. Commands still run one at a time on the
// message thread.
DWORD WINAPI RequestPipeThread(void*) {
  Log("requests: pipe \\\\.\\pipe\\StemMixerRequests ready");
  for (;;) {
    HANDLE pipe = CreateNamedPipeW(L"\\\\.\\pipe\\StemMixerRequests", PIPE_ACCESS_DUPLEX,
                                   PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 8,
                                   4096, 4096, 0, nullptr);
    if (pipe == INVALID_HANDLE_VALUE) {
      DWORD err = GetLastError();
      if (err == ERROR_PIPE_BUSY) {  // all 8 instances serve clients: wait for one to finish
        Sleep(100);
        continue;
      }
      Log("requests: CreateNamedPipe failed (%lu), request playlist off", err);
      return 0;
    }
    if (!(ConnectNamedPipe(pipe, nullptr) || GetLastError() == ERROR_PIPE_CONNECTED)) {
      CloseHandle(pipe);
      continue;
    }
    HANDLE t = CreateThread(nullptr, 0, RequestClientThread, pipe, 0, nullptr);
    if (t) CloseHandle(t);
    else RequestClientThread(pipe);  // no thread: serve inline, as before
  }
}

void StartRequestPipe() {
  if (!GetPrivateProfileIntW(L"Requests", L"Pipe", 1, g_iniPath)) return;
  if (!g_ownerProc) {
    Log("requests: main window subclass missing - request playlist off");
    return;
  }
  g_wmRequest = RegisterWindowMessageW(L"StemMixerRequest");
  CloseHandle(CreateThread(nullptr, 0, RequestPipeThread, nullptr, 0, nullptr));
}

// Drags the strips along with the main window as it moves. The 50 ms strip timer
// alone lags a window drag visibly (WM_TIMER is the lowest-priority message), so
// the owner's own move shifts the strips by the same delta at once; the timer
// still sets the exact JUCE-derived rect afterwards. Runs on rekordbox's message
// thread, hence SWP_ASYNCWINDOWPOS: the move is queued to the strips' thread
// instead of waiting on it.
void ShiftStripsWithOwner(HWND owner) {
  static HWND lastOwner;
  static POINT last;
  RECT r;
  if (!GetWindowRect(owner, &r)) return;
  bool fresh = owner != lastOwner;
  int dx = r.left - last.x, dy = r.top - last.y;
  lastOwner = owner;
  last = {r.left, r.top};
  if (fresh || (!dx && !dy) || IsIconic(owner)) return;
  for (HWND s : g_strip) {
    RECT sr;
    if (!s || !IsWindowVisible(s) || !GetWindowRect(s, &sr)) continue;
    SetWindowPos(s, nullptr, sr.left + dx, sr.top + dy, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
  }
}

// rekordbox's importer runs a modal message loop, which delivers the next command in the
// middle of the running one; its db and importer are not built for that. Such a command
// waits here and is posted again once the running one is done. Message thread only.
bool g_inCommand = false;
// Window property: the procedure a hooked window had, as several can be hooked at once.
constexpr wchar_t kOwnProcProp[] = L"StemMixerProc";
std::vector<MSG> g_deferred;

LRESULT CALLBACK OwnerProc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (h == g_owner && m == WM_WINDOWPOSCHANGED && !(reinterpret_cast<WINDOWPOS*>(l)->flags & SWP_NOMOVE)) ShiftStripsWithOwner(h);
  if ((m == g_wmImport && g_wmImport) || (m == g_wmRequest && g_wmRequest)) {
    if (g_inCommand) {
      g_deferred.push_back({h, m, w, l});
      return 0;
    }
    g_inCommand = true;
    if (m == g_wmRequest) HandleRequestMessage(l);
    else if (w == 1) LogImportPlaylist();
    else HandleImportMessage();
    g_inCommand = false;
    std::vector<MSG> waiting;
    waiting.swap(g_deferred);
    for (const MSG& d : waiting)
      if (!PostMessageW(h, d.message, d.wParam, d.lParam))  // the window went away meanwhile
        PostMessageW(g_owner, d.message, d.wParam, d.lParam);
    return 0;
  }
  if (m == g_wmWave && g_wmWave) {
    RepaintWidget(reinterpret_cast<char*>(l), int(uint32_t(w)), int(uint32_t(uint64_t(w) >> 32)));
    return 0;
  }
  auto own = reinterpret_cast<WNDPROC>(GetPropW(h, kOwnProcProp));
  return CallWindowProcW(own ? own : g_ownerProc, h, m, w, l);
}

// Subclasses g_owner with OwnerProc. g_ownerProc is set before the swap, so a
// message that arrives in between still reaches rekordbox's own procedure.
bool SubclassOwner() {
  // a window that came back: hooked again, OwnerProc would call itself forever
  if (GetPropW(g_owner, kOwnProcProp)) return true;
  auto prev = reinterpret_cast<WNDPROC>(GetWindowLongPtrW(g_owner, GWLP_WNDPROC));
  if (!prev) return false;
  WNDPROC old = g_ownerProc;
  g_ownerProc = prev;
  if (!SetPropW(g_owner, kOwnProcProp, reinterpret_cast<HANDLE>(prev))) {
    g_ownerProc = old;
    return false;
  }
  if (SetWindowLongPtrW(g_owner, GWLP_WNDPROC, reinterpret_cast<LONG_PTR>(&OwnerProc))) return true;
  RemovePropW(g_owner, kOwnProcProp);
  g_ownerProc = old;  // windows hooked earlier still need it
  return false;
}

void InstallWaveRefresh() {
  for (auto& row : g_waveShown)
    for (int& v : row) v = R->kIsoUnity;
  g_wmWave = RegisterWindowMessageW(L"StemMixerWaveformRepaint");
  if (!SubclassOwner()) Log("main window subclass failed - waveform repaints may lag");
  g_waveEvent = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  CloseHandle(CreateThread(nullptr, 0, WaveThread, nullptr, 0, nullptr));
}

// Called every 50 ms: wakes the waveform worker when a level moved.
void PollWaveRefresh() {
  if (!g_waveEvent) return;
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s)
      if (g_waveShown[d][s] != g_value[d][s]) {
        SetEvent(g_waveEvent);
        return;
      }
}

bool InstallMidiHook();
void LoadMidiIni();

// ---- update popup: at startup rekordbox runs "Upmgr rekordbox.exe -ua" (its
// update manager, a separate JUCE app that shows the "new version" window). With
// [Update] BlockAutoCheck=1 (default) that one call is replaced by a 5-byte NOP,
// so the automatic check never starts; the manual "-u" launch is not touched.
// The patch is byte-verified: the site must still be "call <launcher>".
void InstallUpdateBlock() {
  if (!GetPrivateProfileIntW(L"Update", L"BlockAutoCheck", 1, g_iniPath)) {
    Log("update check: automatic Upmgr launch allowed ([Update] BlockAutoCheck=0)");
    return;
  }
  if (!Has(R->kRvaUpdaterAutoCall) || !Has(R->kRvaUpdaterLaunch)) {
    Log("update check: block not ported for rekordbox %s", R->versionName);
    return;
  }
  uint8_t expect[5] = {0xe8};  // call rel32 -> the Upmgr launcher
  const int32_t rel = int32_t(R->kRvaUpdaterLaunch - (R->kRvaUpdaterAutoCall + 5));
  memcpy(expect + 1, &rel, 4);
  const uint8_t nop5[5] = {0x0f, 0x1f, 0x44, 0x00, 0x00};
  if (PatchCode(g_base + R->kRvaUpdaterAutoCall, expect, nop5, sizeof(nop5)))
    Log("update check: automatic Upmgr launch blocked ([Update] BlockAutoCheck=1)");
  else
    Log("update check: unexpected code at the Upmgr launch - not blocked");
}

// ---- 1 ms echo ----
// BEAT < on ECHO's shortest step (1/16) goes one step further, to 1 ms (the DJM's TIME
// minimum, Garrix-style builds); BEAT > from there is rekordbox's own: back to 1/16
// (beatUp's ms-mode branch picks the first step longer than the ms). Same as mac/.
// FxBeatParameter layout (src/offsets/rb_<v>.h, kRvaFxBeatDown): kFxBeatDownBytes pins
// the reads of +0x00 / +0x04 / +0x14 / +0x28; ms at +0x2c (getTimeMsec returns it in
// ms mode, getText shows "<ms>ms"), its floor at +0x30 (ECHO: 10), name at +0x38.
constexpr uint32_t kBeatFlags = 0x00, kBeatMsMode = 0x04, kBeatIndex = 0x28, kBeatMs = 0x2c, kBeatMinMs = 0x30,
                   kBeatName = 0x38;

using BeatDownFn = void(__fastcall*)(void* param, double bpm);
BeatDownFn g_beatDown = nullptr;

bool IsEchoBeat(char* p) {
  const char* name = nullptr;  // juce::String: a pointer to its UTF-8 text
  if (!SafeRead(p + kBeatName, &name) || !name) return false;
  __try {
    return _stricmp(name, "echo") == 0;  // "ECHO" here, "echo" on macOS
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return false;
  }
}

void __fastcall HookBeatDown(void* param, double bpm) {
  auto p = static_cast<char*>(param);
  auto at = [p](uint32_t off) -> int32_t& { return *reinterpret_cast<int32_t*>(p + off); };
  if ((at(kBeatFlags) & 0x10001) == 1 && IsEchoBeat(p)) {
    if (!at(kBeatMsMode) && at(kBeatIndex) == 0) {
      at(kBeatMinMs) = 1;  // the TIME encoder clamps the ms to [+0x30, +0x34]; ECHO's +0x30 is 10
      at(kBeatMs) = 1;
      at(kBeatMsMode) = 1;
      return;
    }
    if (at(kBeatMsMode) && at(kBeatMs) <= 1) return;  // already at the bottom
  }
  g_beatDown(param, bpm);
}

// The four calls to beatDown (both panels' button click and beatDown) go through a
// jump stub to HookBeatDown; each site is byte-verified.
void InstallEchoMs() {
  const uint32_t sites[] = {R->kRvaFxBeatDownCallMultiClick, R->kRvaFxBeatDownCallMulti,
                            R->kRvaFxBeatDownCallSingleClick, R->kRvaFxBeatDownCallSingle};
  if (!Has(R->kRvaFxBeatDown) || std::any_of(std::begin(sites), std::end(sites), [](uint32_t s) { return !Has(s); })) {
    Log("1 ms echo: not ported for rekordbox %s", R->versionName);
    return;
  }
  if (memcmp(reinterpret_cast<void*>(g_base + R->kRvaFxBeatDown), R->kFxBeatDownBytes.p, R->kFxBeatDownBytes.len) != 0) {
    Log("1 ms echo: unexpected code at FxBeatParameter::beatDown - off");
    return;
  }
  uint8_t* stub = AllocNear(4096);
  if (!stub) {
    Log("1 ms echo: no memory near the exe - off");
    return;
  }
  Asm a{stub};
  a.movRaxImm(reinterpret_cast<uintptr_t>(&HookBeatDown));
  a.b({0xff, 0xe0});  // jmp rax (rcx = param, xmm1 = bpm untouched)
  FlushInstructionCache(GetCurrentProcess(), stub, 4096);
  g_beatDown = reinterpret_cast<BeatDownFn>(g_base + R->kRvaFxBeatDown);
  int patched = 0;
  for (uint32_t site : sites) {
    uint8_t expect[5] = {0xe8}, call[5] = {0xe8};
    const int32_t rel = int32_t(R->kRvaFxBeatDown - (site + 5));
    const int32_t relStub = int32_t(reinterpret_cast<intptr_t>(stub) - intptr_t(g_base + site + 5));
    memcpy(expect + 1, &rel, 4);
    memcpy(call + 1, &relStub, 4);
    if (PatchCode(g_base + site, expect, call, sizeof(call)))
      ++patched;
    else
      Log("1 ms echo: unexpected code at the beatDown call 0x%x - that one left alone", site);
  }
  Log("1 ms echo: %s (%d of 4 calls)", patched ? "on" : "off", patched);
}

bool InstallHooks() {
  if (memcmp(reinterpret_cast<void*>(g_base + R->kRvaSetPartIso), R->kSetPartIsoBytes.p, R->kSetPartIsoBytes.len) != 0) {
    Log("unexpected code at setPartIsoValue - does not match table %s? StemMixer disabled", R->versionName);
    return false;
  }
  if (!InlineHook(g_base + R->kRvaCreateDeckPlayer, R->kCreateDeckPlayerPrologue.p, R->kCreateDeckPlayerPrologue.len,
                  reinterpret_cast<void*>(&HookCreateDeckPlayer), reinterpret_cast<void**>(&g_origCreate))) {
    Log("deck player factory hook failed - StemMixer disabled");
    return false;
  }
  if (!PatchVtableSlot(R->kSlotSetPartIso, reinterpret_cast<void*>(&HookSetIso), reinterpret_cast<void**>(&g_origSetIso), R->kRvaSetPartIso)) {
    Log("vtable hook (iso) failed; using direct calls without mirroring");
    g_origSetIso = reinterpret_cast<SetPartIsoFn>(g_base + R->kRvaSetPartIso);
  }
  if (!PatchVtableSlot(R->kSlotSetPartMute, reinterpret_cast<void*>(&HookSetMute), reinterpret_cast<void**>(&g_origSetMute), R->kRvaSetPartMute))
    Log("vtable hook (mute) failed");
  g_gainTable = reinterpret_cast<const float*>(g_base + R->kRvaIsoGainTable);
  if (!InstallLayoutPatch()) Log("mixer layout patch failed - stem knobs disabled");
  if (!InstallWaveformPatch()) Log("waveform patch failed - STEM waveform ignores the stem knobs");
  LoadMidiIni();
  if (!InstallMidiHook()) Log("midiInOpen hook failed - MIDI pad + jog control disabled");
  InstallUpdateBlock();
  InstallEchoMs();
  return true;
}

// ---------------------------------------------------------------- UI

constexpr int kColW = 54, kSliderH = 190, kDeckGap = 18, kMargin = 14;
HBRUSH g_bg, g_panel;
HFONT g_font, g_fontBold, g_fontTiny;
const COLORREF kText = RGB(220, 220, 220), kBg = RGB(24, 24, 26), kStemColor[kStems] = {
    RGB(0x4f, 0xc3, 0xf7), RGB(0xb3, 0x9d, 0xdb), RGB(0xff, 0xb7, 0x4d), RGB(0x81, 0xc7, 0x84)};

void FormatValue(int pos, wchar_t* buf, size_t n) {
  float g = g_gainTable ? g_gainTable[pos] : pos / 128.0f;
  if (g <= 0.0001f)
    swprintf(buf, n, L"-inf");
  else
    swprintf(buf, n, L"%+.1f dB", 20.0 * std::log10(g));
}

void SyncControl(int d, int s) {
  if (g_strip[d]) InvalidateRect(g_strip[d], nullptr, FALSE);
  SendMessageW(g_slider[d][s], TBM_SETPOS, TRUE, R->kIsoSteps - g_value[d][s]);
  wchar_t buf[32];
  FormatValue(g_value[d][s], buf, 32);
  SetWindowTextW(g_label[d][s], buf);
}

void LoadIni() {
  for (int s = 0; s < kStems; ++s) g_partId[s] = GetPrivateProfileIntW(L"Parts", kStemNames[s], g_partId[s], g_iniPath);
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s) g_value[d][s] = R->kIsoUnity;
}

constexpr int kDeckW = kStems * kColW;
constexpr int kPanelH = kMargin + 22 + 6 + 22 + 4 + kSliderH + 4 + 18 + 6 + 24 + 8 + 18 + kMargin;
constexpr DWORD kPanelStyle = WS_POPUP | WS_CAPTION | WS_SYSMENU;

// Shows the first n deck columns and sizes the panel to fit them.
void SetShownDecks(int n) {
  if (n == g_shownDecks) return;
  g_shownDecks = n;
  for (int d = 0; d < kDecks; ++d)
    for (HWND c : g_deckCtl[d]) ShowWindow(c, d < n ? SW_SHOWNA : SW_HIDE);
  RECT rc{0, 0, kMargin * 2 + n * kDeckW + (n - 1) * kDeckGap, kPanelH};
  AdjustWindowRectEx(&rc, kPanelStyle, FALSE, WS_EX_TOOLWINDOW);
  SetWindowPos(g_wnd, nullptr, 0, 0, rc.right - rc.left, rc.bottom - rc.top, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
  if (g_midiStatus)
    SetWindowPos(g_midiStatus, nullptr, 0, 0, n * kDeckW + (n - 1) * kDeckGap, 18, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
  Log("layout has %d decks", n);
}

void RefreshDeckCount() {
  int n = ReadDeckCount();
  SetShownDecks(n ? n : kDecks);
}

// ---------------------------------------------------------------- in-mixer stem knobs
//
// In the 2-deck layout the mixer is widened (see InstallLayoutPatch), leaving a
// free column outside each channel's TRIM/HIGH/MID/LOW knob column. A
// borderless window sits in that column and draws one knob per stem, in the
// same rows and style as rekordbox's EQ knobs.
//
// Each channel's MixerControlComp owns the (hidden) PartIsoControlComp<deck>,
// which tells which deck the channel belongs to.

struct CompRect { int x, y, w, h; };  // screen pixels
int g_knobTop[kDecks];  // logical y of the TRIM knob row inside each column

bool SafePrefixIndex(const char* p, const char* prefix, int* idx) {
  __try {
    size_t n = strlen(prefix);
    if (!p || strncmp(p, prefix, n) != 0 || p[n] < '0' || p[n] > '9' || p[n + 1]) return false;
    *idx = p[n] - '0';
    return true;
  } __except (EXCEPTION_EXECUTE_HANDLER) {
    return false;
  }
}

struct JuceComp {
  char* ptr;
  const char* name;
  int x, y, w, h;  // absolute, logical
  bool visible;
};

bool ReadComp(char* comp, int ox, int oy, JuceComp* out) {
  uint32_t flags = 0;
  int b[4];
  if (!comp || !SafeRead(comp + R->kFlags, &flags) || !SafeRead(comp + R->kBounds, &b)) return false;
  out->ptr = comp;
  out->name = nullptr;
  SafeRead(comp + R->kName, &out->name);
  out->x = ox + b[0];
  out->y = oy + b[1];
  out->w = b[2];
  out->h = b[3];
  out->visible = (flags & R->kVisibleBit) != 0;
  return true;
}

int Children(char* comp, char** out, int max) {
  char** kids = nullptr;
  int n = 0;
  if (!SafeRead(comp + R->kChildren, &kids) || !SafeRead(comp + R->kChildCount, &n) || !kids || n <= 0 || n > 2000)
    return 0;
  int k = 0;
  for (int i = 0; i < n && k < max; ++i)
    if (SafeRead(kids + i, &out[k])) ++k;
  return k;
}

// Walks the visible tree; for every channel records the free column next to
// its knob column (left of it for channels left of the mixer centre).
void FindMixerSlots(const JuceComp& c, const JuceComp* parent, int depth, CompRect* logical) {
  if (depth > 40 || !c.visible) return;
  std::vector<char*> kids(512);
  kids.resize(Children(c.ptr, kids.data(), int(kids.size())));
  std::vector<JuceComp> k(kids.size());
  int m = 0;
  for (char* kid : kids)
    if (ReadComp(kid, c.x, c.y, &k[m])) ++m;
  for (int i = 0; i < m; ++i) {
    int d = -1;
    if (!SafePrefixIndex(k[i].name, R->kPartIsoCompPrefix, &d) || d < 0 || d >= kDecks || !parent) continue;
    // c = this channel's MixerControlComp, parent = MixerControlPanel. The column
    // spans the mixer box's full height so both read as one panel.
    int box[4];
    if (!SafeRead(parent->ptr + R->kMixerBoxRect, &box) || box[2] <= 0) return;
    int bx = parent->x + box[0], by = parent->y + box[1];
    bool left = c.x + c.w / 2 < bx + box[2] / 2;
    logical[d] = {left ? bx - R->kStemColumnW : bx + box[2], by, R->kStemColumnW, box[3]};
    g_knobTop[d] = c.y - by;
    return;
  }
  for (int i = 0; i < m; ++i) FindMixerSlots(k[i], &c, depth + 1, logical);
}

double g_uiScale = 1.0;
bool g_layoutWide = false;  // current layout has the stem columns

// rect[d].w == 0 when deck d has no visible mixer channel.
void FindStripRects(CompRect rect[kDecks]) {
  for (int d = 0; d < kDecks; ++d) rect[d] = {};
  if (!g_layoutWide || !g_owner || IsIconic(g_owner) || !IsWindowVisible(g_owner)) return;
  auto peer = reinterpret_cast<char*>(GetWindowLongPtrW(g_owner, R->kPeerFromHwnd));
  char* topPtr = nullptr;
  JuceComp top;
  if (!peer || !SafeRead(peer + R->kPeerComponent, &topPtr) || !ReadComp(topPtr, 0, 0, &top) || top.w <= 0) return;
  top.x = top.y = 0;  // work in coordinates relative to the top-level component
  CompRect logical[kDecks] = {};
  FindMixerSlots(top, nullptr, 0, logical);
  // Component coordinates are logical; map them onto the window's client area.
  RECT cr;
  GetClientRect(g_owner, &cr);
  POINT org{0, 0};
  ClientToScreen(g_owner, &org);
  g_uiScale = double(cr.right) / top.w;
  for (int d = 0; d < kDecks; ++d)
    if (logical[d].w > 0)
      rect[d] = {org.x + int(std::lround(logical[d].x * g_uiScale)), org.y + int(std::lround(logical[d].y * g_uiScale)),
                 int(std::lround(logical[d].w * g_uiScale)), int(std::lround(logical[d].h * g_uiScale))};
}

void UpdateStrips() {
  bool four = FourStemsEnabled();
  bool redraw = four != g_fourStems;
  g_fourStems = four;
  int layout = 0;
  g_layoutWide = ReadSettingInt(R->kDjLayoutKey, &layout) && layout == 0x12;
  CompRect r[kDecks];
  FindStripRects(r);
  for (int d = 0; d < kDecks; ++d) {
    HWND h = g_strip[d];
    if (!h) continue;
    if (r[d].w <= 0) {
      if (IsWindowVisible(h)) ShowWindow(h, SW_HIDE);
      continue;
    }
    RECT cur;
    GetWindowRect(h, &cur);
    if (cur.left != r[d].x || cur.top != r[d].y || cur.right - cur.left != r[d].w || cur.bottom - cur.top != r[d].h || !IsWindowVisible(h)) {
      SetWindowPos(h, nullptr, r[d].x, r[d].y, r[d].w, r[d].h, SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW);
      redraw = true;
    }
    if (redraw) InvalidateRect(h, nullptr, FALSE);
  }
}

// Stems top to bottom. 4 stems use the TRIM..LOW rows, 3 stems the HIGH..LOW rows.
int StripStems(int* out) {
  int n = 0;
  for (int s = 0; s < kStems; ++s)
    if (g_fourStems || s != 2) out[n++] = s;
  return n;
}

// Knob centre (client pixels) of row i out of n.
POINT KnobCenter(HWND h, int i, int n) {
  RECT rc;
  GetClientRect(h, &rc);
  int d = int(GetWindowLongPtrW(h, GWLP_USERDATA));
  double s = g_uiScale;
  int row = i + (4 - n);
  return {rc.right / 2, int(std::lround((g_knobTop[d] + row * R->kKnobPitch + R->kKnobSize / 2.0) * s))};
}

int StripStemAt(HWND h, int y) {
  int cols[kStems];
  int n = StripStems(cols);
  int best = cols[0], bestDist = INT_MAX;
  for (int i = 0; i < n; ++i) {
    int dist = std::abs(KnobCenter(h, i, n).y - y);
    if (dist < bestDist) { bestDist = dist; best = cols[i]; }
  }
  return best;
}

void SetStemValue(int d, int s, int v) {
  if (v == g_value[d][s]) return;
  g_value[d][s] = v;
  ApplyStem(d, s);
  if (g_wnd) PostMessageW(g_wnd, WM_APP_SYNC, d, s);
  InvalidateRect(g_strip[d], nullptr, FALSE);
}

// Kills a stem, or brings a killed one back to 0 dB (knob right-click), as on macOS.
void ToggleStemKill(int d, int s) {
  SetStemValue(d, s, g_value[d][s] == 0 ? R->kIsoUnity : 0);
}

// A tap on the stem's MIDI modifier flips IN / OUT (see g_out): IN (lit) -> killed,
// OUT (dark) -> 0 dB. The new level always differs (IN is above 0, OUT below 0 dB),
// so SetStemValue -> ApplyStem -> TrackInOut flips the state.
void PadTapStem(int d, int s) {
  SetStemValue(d, s, g_out[d][s] ? R->kIsoUnity : 0);
}

int g_dragStem = -1, g_dragStartY = 0, g_dragStartValue = 0;

void PaintStrip(HWND h, int d) {
  using namespace Gdiplus;
  PAINTSTRUCT ps;
  HDC wdc = BeginPaint(h, &ps);
  RECT rc;
  GetClientRect(h, &rc);
  HDC dc = CreateCompatibleDC(wdc);
  HBITMAP bmp = CreateCompatibleBitmap(wdc, rc.right, rc.bottom);
  HGDIOBJ oldBmp = SelectObject(dc, bmp);
  {
    Graphics g(dc);
    g.SetSmoothingMode(SmoothingModeAntiAlias);
    g.SetTextRenderingHint(TextRenderingHintAntiAlias);
    g.Clear(Color(255, 30, 30, 30));  // rekordbox mixer background

    double s = g_uiScale;
    float radius = float(9.5 * s);
    Pen ring(Color(255, 62, 62, 62), float(2.2 * s));
    Pen valuePen(Color(255, 30, 136, 229), float(2.2 * s));
    SolidBrush pointer(Color(255, 235, 235, 235));
    SolidBrush pointerOff(Color(255, 110, 110, 110));

    int cols[kStems];
    int n = StripStems(cols);
    for (int i = 0; i < n; ++i) {
      int st = cols[i];
      POINT c = KnobCenter(h, i, n);
      int v = g_value[d][st];
      bool kill = v == 0;
      RectF box(c.x - radius, c.y - radius, 2 * radius, 2 * radius);
      // 300 degree arc open at the bottom; GDI+ angles are clockwise from 3 o'clock
      g.DrawArc(&ring, box, 120.0f, 300.0f);
      float angle = -150.0f + 300.0f * v / R->kIsoSteps;  // 0 = straight up
      float unity = -150.0f + 300.0f * R->kIsoUnity / R->kIsoSteps;
      if (std::abs(angle - unity) > 0.5f) g.DrawArc(&valuePen, box, 270.0f + std::min(angle, unity), std::abs(angle - unity));
      // pointer: small bar at the rim
      GraphicsState state = g.Save();
      g.TranslateTransform(float(c.x), float(c.y));
      g.RotateTransform(angle);
      g.FillRectangle(kill ? &pointerOff : &pointer, RectF(float(-1.1 * s), -radius - float(1.5 * s), float(2.2 * s), float(6.5 * s)));
      g.Restore(state);
    }
  }
  // Labels: rekordbox's TRIM/HIGH/MID/LOW use juce::Font("Arial", 10.0f, bold). JUCE
  // height = ascent + descent (1.117 em for Arial) and JUCE fills the unhinted glyph
  // outlines, which looks heavier than hinted text - so draw the outline as a path.
  {
    using namespace Gdiplus;
    Graphics g(dc);
    g.SetSmoothingMode(SmoothingModeAntiAlias);
    double sc = g_uiScale;
    FontFamily family(L"Arial");
    StringFormat center(StringFormatFlagsNoWrap | StringFormatFlagsNoClip);
    center.SetAlignment(StringAlignmentCenter);
    center.SetLineAlignment(StringAlignmentCenter);
    int cols[kStems];
    int n = StripStems(cols);
    for (int i = 0; i < n; ++i) {
      int st = cols[i];
      POINT c = KnobCenter(h, i, n);
      Color col = g_value[d][st] == 0 ? Color(255, 110, 110, 110) : Color(255, 255, 255, 255);
      SolidBrush fill(col);
      GraphicsPath path;
      RectF lr(-6.0f, float(c.y + 8 * sc), float(rc.right + 12), float(10 * sc));  // knob top + 20, 10 high
      path.AddString(kStemNames[st], -1, &family, FontStyleBold, float(10.0 / 1.117 * sc), lr, &center);
      g.FillPath(&fill, &path);
    }
  }
  BitBlt(wdc, 0, 0, rc.right, rc.bottom, dc, 0, 0, SRCCOPY);
  SelectObject(dc, oldBmp);
  DeleteObject(bmp);
  DeleteDC(dc);
  EndPaint(h, &ps);
}

void UpdatePadLeds();

LRESULT CALLBACK StripProc(HWND h, UINT m, WPARAM w, LPARAM l) {
  int d = int(GetWindowLongPtrW(h, GWLP_USERDATA));
  switch (m) {
    case WM_MOUSEACTIVATE:
      return MA_NOACTIVATE;
    case WM_LBUTTONDOWN:  // drag up/down like rekordbox knobs
      g_dragStem = StripStemAt(h, GET_Y_LPARAM(l));
      g_dragStartY = GET_Y_LPARAM(l);
      g_dragStartValue = g_value[d][g_dragStem];
      SetCapture(h);
      return 0;
    case WM_MOUSEMOVE:
      if (g_dragStem >= 0 && GetCapture() == h) {
        int dy = g_dragStartY - GET_Y_LPARAM(l);
        SetStemValue(d, g_dragStem, std::clamp(g_dragStartValue + int(dy * R->kIsoSteps / (150 * g_uiScale)), 0, R->kIsoSteps));
      }
      return 0;
    case WM_LBUTTONUP:
      ReleaseCapture();
      g_dragStem = -1;
      return 0;
    case WM_CAPTURECHANGED:
      g_dragStem = -1;
      return 0;
    case WM_LBUTTONDBLCLK:  // back to 0 dB
      SetStemValue(d, StripStemAt(h, GET_Y_LPARAM(l)), R->kIsoUnity);
      return 0;
    case WM_RBUTTONDOWN:  // kill toggle
      ToggleStemKill(d, StripStemAt(h, GET_Y_LPARAM(l)));
      return 0;
    case WM_MOUSEWHEEL: {
      POINT p{GET_X_LPARAM(l), GET_Y_LPARAM(l)};
      ScreenToClient(h, &p);
      int s = StripStemAt(h, p.y);
      int step = GET_WHEEL_DELTA_WPARAM(w) > 0 ? 8 : -8;
      SetStemValue(d, s, std::clamp(g_value[d][s] + step, 0, R->kIsoSteps));
      return 0;
    }
    case WM_ERASEBKGND:
      return 1;
    case WM_PAINT:
      PaintStrip(h, d);
      return 0;
    case WM_TIMER:
      UpdateStrips();
      PollWaveRefresh();
      UpdatePadLeds();
      return 0;
  }
  return DefWindowProcW(h, m, w, l);
}

void CreateStripWindows();

void CreateStrips() {
  ULONG_PTR token;
  Gdiplus::GdiplusStartupInput in;
  Gdiplus::GdiplusStartup(&token, &in, nullptr);
  WNDCLASSW wc{};
  wc.style = CS_DBLCLKS;
  wc.lpfnWndProc = StripProc;
  wc.hInstance = g_self;
  wc.hCursor = LoadCursor(nullptr, IDC_HAND);
  wc.lpszClassName = L"StemMixerStrip";
  RegisterClassW(&wc);
  CreateStripWindows();
}

// The strips are popups owned by g_owner so they stay just above rekordbox in
// the z-order. Re-owning them later (GWLP_HWNDPARENT) does not re-link that, so
// FollowOwnerWindow destroys and re-creates them for a new main window.
void CreateStripWindows() {
  g_dragStem = -1;
  for (int d = 0; d < kDecks; ++d) {
    if (g_strip[d]) DestroyWindow(g_strip[d]);
    g_strip[d] = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, L"StemMixerStrip", L"", WS_POPUP, 0, 0, 10, 10, g_owner, nullptr, g_self,
                                 nullptr);
    SetWindowLongPtrW(g_strip[d], GWLP_USERDATA, d);
  }
  SetTimer(g_strip[0], 2, 50, nullptr);
}

// ---------------------------------------------------------------- MIDI: modifier + jog
//
// rekordbox (JUCE Win32MidiService) opens controllers with midiInOpen and a
// callback. The import is redirected so every incoming short message passes
// through HandleMidi first. While a learned modifier (e.g. a PAD FX pad) is
// held, the deck's jog wheel changes that modifier's stem level and the jog
// messages are swallowed, so rekordbox does not scratch.
//
// A short press (no jog movement in between) kills/unkills that stem by default
// (ModifierTap=2). With ModifierTap=1 the modifier keeps its own rekordbox
// function instead: its press is held back and replayed on release. If the jog
// was turned meanwhile, the press and the release are both swallowed.
//
// StemMixer.ini, one [Controller.<MIDI name substring>] per controller, loaded
// when rekordbox opens a matching input. Only the first controller opened is
// handled; another one takes over once the first is unplugged:
//   Deck1.VOCAL=97 00         modifier: status byte + data1, hex (Note On ch 8, note 0)
//   Deck1.Jog=B0 21 B0 22 90 36   every message the jog sends (turns and touch)
//   JogSensitivity=0.4        stem steps (of 255) per jog tick; fractions allowed
//   JogEncoding=64            64 = centre 0x40 (Pioneer), 2 = two's complement
// [Midi]:
//   ModifierTap=2             what a press without jog movement does:
//                             2 = kill/unkill the stem, 1 = reaches rekordbox on
//                             release, 0 = nothing (modifiers never reach rekordbox)

struct MidiKey {
  uint8_t status = 0, data1 = 0;  // note on/off -> 0x9n, CC -> 0xBn
  bool operator==(const MidiKey& o) const { return status == o.status && data1 == o.data1; }
};

struct MidiCtx {
  DWORD_PTR callback, instance;
  std::wstring sec, name;  // its [Controller.*] section and MIDI input name
  HMIDIIN port = nullptr;
};

struct HeldMod {
  bool down = false, usedJog = false;
  DWORD pressMsg = 0;
  DWORD_PTR pressTime = 0;
  HMIDIIN port = nullptr;
  MidiCtx* ctx = nullptr;
  int jogTicks = 0;  // |jog movement| while held; usedJog only once it passes kTapJogTolerance
};

// A press counts as a tap unless the jog really turned while the pad was held.
// Pressing a pad makes the DDJ-FLX4 jog send a stray tick now and then, and resting
// a finger on the jog top sends touch notes (delta 0); both used to swallow the tap
// ("sometimes the pad has to be pressed harder", user report on 7.2.20).
constexpr int kTapJogTolerance = 3;

struct DeckMidi {
  bool hasMod[kStems] = {};
  MidiKey mod[kStems];
  std::vector<MidiKey> jog;
};

std::mutex g_midiMx;
DeckMidi g_midi[kDecks];
HeldMod g_held[kDecks][kStems];
double g_jogSens = 0.1;  // stem steps per jog tick (fractions accumulate)
double g_jogRemainder[kDecks][kStems];
// jog statistics while a modifier is held, logged on release (for tuning JogSensitivity)
int g_jogMsgs[kDecks][128], g_jogSum[kDecks][128];

void LogJogStats(int d, int s) {
  for (int c = 0; c < 128; ++c)
    if (g_jogMsgs[d][c]) Log("deck %d%s: jog data1 %02X sent %d messages, total delta %d", d + 1, "", c, g_jogMsgs[d][c], g_jogSum[d][c]);
  memset(g_jogMsgs[d], 0, sizeof(g_jogMsgs[d]));
  memset(g_jogSum[d], 0, sizeof(g_jogSum[d]));
  (void)s;
}
int g_jogEncoding = 64;
int g_modifierTap = 2;  // 0 = swallow, 1 = replay to rekordbox, 2 = kill toggle
std::wstring g_controller;      // "Controller.<name>" section of the handled controller, "" = none (g_midiMx)
std::wstring g_controllerPort;  // its MIDI input name (g_midiMx)

// learn wizard: steps 0..kStems-1 = modifiers, kStems = jog
int g_learnDeck = -1, g_learnStep = 0;
DWORD g_learnJogUntil = 0;
constexpr UINT WM_APP_LEARN = WM_APP + 2;
constexpr DWORD kJogLearnMs = 1500;

using MidiInOpenFn = MMRESULT(WINAPI*)(LPHMIDIIN, UINT, DWORD_PTR, DWORD_PTR, DWORD);
MidiInOpenFn g_origMidiInOpen = nullptr;
using MidiOutOpenFn = MMRESULT(WINAPI*)(LPHMIDIOUT, UINT, DWORD_PTR, DWORD_PTR, DWORD);
using MidiOutShortMsgFn = MMRESULT(WINAPI*)(HMIDIOUT, DWORD);
MidiOutOpenFn g_origMidiOutOpen = nullptr;
MidiOutShortMsgFn g_origMidiOutShortMsg = nullptr;
using MidiOutCloseFn = MMRESULT(WINAPI*)(HMIDIOUT);
MidiOutCloseFn g_origMidiOutClose = nullptr;
std::atomic<bool> g_ledResend{false};  // output (re)opened: send every pad LED again
// Held while StemMixer sends pad LEDs and while rekordbox closes the output, so a
// close can never land between reading g_midiOut and sending on it. Both paths take
// it before calling into winmm (same order everywhere: g_ledMx, then winmm).
std::mutex g_ledMx;
std::atomic<HMIDIOUT> g_midiOut{nullptr};  // rekordbox's output handle to the handled controller
std::vector<std::pair<HMIDIOUT, std::wstring>> g_outs;  // open outputs with a [Controller.*] section (g_ledMx)
bool g_logMidiOut = false;                // [Midi] LogOut=1: log rekordbox's note messages to it
bool g_logMidiIn = false;                 // [Midi] LogIn=1: log every message the controller sends
bool g_midiReplay = false;                // [Midi] Replay=1: \\.\pipe\StemMixerMidi feeds rekordbox
// The controller's input port and rekordbox's callback for it, for the replay pipe.
// Calls into rekordbox's MIDI callback are serialized with g_midiFwdMx: JUCE's
// winmm input collector keeps unlocked per-port state (message concatenator).
std::atomic<MidiCtx*> g_replayCtx{nullptr};
std::atomic<HMIDIIN> g_replayPort{nullptr};
std::atomic<DWORD> g_lastMidiStamp{0};    // last real timestamp (ms since midiInStart) ...
std::atomic<ULONGLONG> g_lastMidiTick{0}; // ... and when it arrived, to stamp replayed messages
std::mutex g_midiFwdMx;
bool g_padLeds = true;                    // [Midi] PadLeds=0: no pad LED feedback
int g_ledSent[kDecks][kStems];            // pad LED value last sent, -1 = unknown (UI thread only)

// Normalizes a short message; returns false for messages we never look at.
bool MidiKeyOf(DWORD msg, MidiKey* key, bool* pressed, int* value) {
  uint8_t st = msg & 0xff, d1 = (msg >> 8) & 0x7f, d2 = (msg >> 16) & 0x7f;
  uint8_t type = st & 0xf0, ch = st & 0x0f;
  if (type == 0x80 || type == 0x90) {
    *key = {uint8_t(0x90 | ch), d1};
    *pressed = type == 0x90 && d2 > 0;
  } else if (type == 0xb0) {
    *key = {uint8_t(0xb0 | ch), d1};
    *pressed = d2 > 0;
  } else {
    return false;
  }
  *value = d2;
  return true;
}

int JogDelta(int v) {
  if (g_jogEncoding == 2) return v < 64 ? v : v - 128;
  return v - 64;
}

std::wstring KeyText(const MidiKey& k) {
  wchar_t b[8];
  swprintf(b, 8, L"%02X %02X", k.status, k.data1);
  return b;
}

void SaveDeckMidi(int d) {
  std::wstring sec;
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    sec = g_controller;
  }
  if (sec.empty()) return;  // learned without a controller section: nowhere to save
  wchar_t name[32];
  for (int s = 0; s < kStems; ++s) {
    swprintf(name, 32, L"Deck%d.%s", d + 1, kStemNames[s]);
    WritePrivateProfileStringW(sec.c_str(), name, g_midi[d].hasMod[s] ? KeyText(g_midi[d].mod[s]).c_str() : nullptr, g_iniPath);
  }
  std::wstring jog;
  for (const MidiKey& k : g_midi[d].jog) jog += (jog.empty() ? L"" : L" ") + KeyText(k);
  swprintf(name, 32, L"Deck%d.Jog", d + 1);
  WritePrivateProfileStringW(sec.c_str(), name, jog.empty() ? nullptr : jog.c_str(), g_iniPath);
}

std::vector<MidiKey> ParseKeys(const wchar_t* text) {
  std::vector<MidiKey> out;
  unsigned a, b;
  int used;
  while (swscanf(text, L" %x %x%n", &a, &b, &used) == 2) {
    out.push_back({uint8_t(a), uint8_t(b)});
    text += used;
  }
  return out;
}

// The "Controller.<name>" section whose <name> is part of a MIDI port name, or "".
std::wstring ControllerFor(const wchar_t* port) {
  wchar_t names[4096];
  if (!GetPrivateProfileSectionNamesW(names, 4096, g_iniPath)) return L"";
  for (const wchar_t* sec = names; *sec; sec += wcslen(sec) + 1)
    if (!wcsncmp(sec, L"Controller.", 11) && sec[11] && wcsstr(port, sec + 11)) return sec;
  return L"";
}

// True while a MIDI input with exactly this name is plugged in.
bool InputPresent(const std::wstring& port) {
  for (UINT i = 0, n = midiInGetNumDevs(); i < n; ++i) {
    MIDIINCAPSW caps{};
    if (midiInGetDevCapsW(i, &caps, sizeof(caps)) == MMSYSERR_NOERROR && port == caps.szPname) return true;
  }
  return false;
}

// Longest ini value read (a jog or pad mapping lists many keys); longer ones count as truncated.
constexpr DWORD kIniValueChars = 4096;

// Loads a controller's pad + jog mapping; it replaces the one in use.
void LoadController(const std::wstring& sec, const wchar_t* port) {
  wchar_t buf[kIniValueChars], name[32], sens[32];
  DeckMidi decks[kDecks];
  for (int d = 0; d < kDecks; ++d) {
    for (int s = 0; s < kStems; ++s) {
      swprintf(name, 32, L"Deck%d.%s", d + 1, kStemNames[s]);
      GetPrivateProfileStringW(sec.c_str(), name, L"", buf, kIniValueChars, g_iniPath);
      auto keys = ParseKeys(buf);
      decks[d].hasMod[s] = !keys.empty();
      if (!keys.empty()) decks[d].mod[s] = keys[0];
    }
    swprintf(name, 32, L"Deck%d.Jog", d + 1);
    GetPrivateProfileStringW(sec.c_str(), name, L"", buf, kIniValueChars, g_iniPath);
    decks[d].jog = ParseKeys(buf);
  }
  GetPrivateProfileStringW(sec.c_str(), L"JogSensitivity", L"0.1", sens, 32, g_iniPath);
  int enc = GetPrivateProfileIntW(sec.c_str(), L"JogEncoding", 64, g_iniPath);
  std::lock_guard<std::mutex> lk(g_midiMx);
  for (int d = 0; d < kDecks; ++d) g_midi[d] = decks[d];
  // a pad held on the controller before this one is never released here
  for (auto& row : g_held)
    for (HeldMod& hm : row) hm = {};
  g_jogSens = std::clamp(_wtof(sens), 0.01, 50.0);
  g_jogEncoding = enc;
  g_controller = sec;
  g_controllerPort = port;
}

// An ini from before [Controller.*] (install.ps1 keeps the old one): its [Midi] pad + jog
// mapping moves to [Controller.<Device>], else no controller would be handled.
void MigrateMidiIni() {
  const wchar_t* none = L"\x01";  // "key absent" (an empty value is a real one)
  wchar_t v[kIniValueChars], cur[kIniValueChars], dev[64], name[32];
  GetPrivateProfileStringW(L"Midi", L"Device", L"", dev, 64, g_iniPath);
  std::wstring sec = std::wstring(L"Controller.") + (dev[0] ? dev : L"DDJ-FLX4");
  std::vector<std::wstring> keys = {L"JogSensitivity", L"JogEncoding"};
  for (int d = 0; d < kDecks; ++d) {
    for (int s = 0; s < kStems; ++s) swprintf(name, 32, L"Deck%d.%s", d + 1, kStemNames[s]), keys.push_back(name);
    swprintf(name, 32, L"Deck%d.Jog", d + 1), keys.push_back(name);
  }
  int moved = 0;
  for (const std::wstring& k : keys) {
    // a value cut off by the buffer stays where it is: moving it would lose its end
    if (GetPrivateProfileStringW(L"Midi", k.c_str(), none, v, kIniValueChars, g_iniPath) >= kIniValueChars - 1) {
      Log("MIDI: [Midi] %ls is too long to move - left there", k.c_str());
      continue;
    }
    if (!wcscmp(v, none)) continue;
    GetPrivateProfileStringW(sec.c_str(), k.c_str(), none, cur, kIniValueChars, g_iniPath);
    if (!wcscmp(cur, none)) WritePrivateProfileStringW(sec.c_str(), k.c_str(), v, g_iniPath);  // a migrated section wins
    WritePrivateProfileStringW(L"Midi", k.c_str(), nullptr, g_iniPath);
    ++moved;
  }
  GetPrivateProfileStringW(L"Midi", L"Device", none, v, kIniValueChars, g_iniPath);
  if (wcscmp(v, none)) WritePrivateProfileStringW(L"Midi", L"Device", nullptr, g_iniPath);
  if (moved) Log("MIDI: moved %d old [Midi] mapping keys to [%ls]", moved, sec.c_str());
}

void LoadMidiIni() {
  MigrateMidiIni();
  g_modifierTap = std::clamp(int(GetPrivateProfileIntW(L"Midi", L"ModifierTap", 2, g_iniPath)), 0, 2);
  g_logMidiOut = GetPrivateProfileIntW(L"Midi", L"LogOut", 0, g_iniPath) != 0;
  g_logMidiIn = GetPrivateProfileIntW(L"Midi", L"LogIn", 0, g_iniPath) != 0;
  g_midiReplay = GetPrivateProfileIntW(L"Midi", L"Replay", 0, g_iniPath) != 0;
  g_padLeds = GetPrivateProfileIntW(L"Midi", L"PadLeds", 1, g_iniPath) != 0;
  for (auto& row : g_ledSent)
    for (int& v : row) v = -1;
}

void StartLearn(int d) {
  std::lock_guard<std::mutex> lk(g_midiMx);
  g_learnDeck = d;
  g_learnStep = 0;
  g_learnJogUntil = 0;
  g_midi[d] = DeckMidi{};
  Log("MIDI learn started for deck %d", d + 1);
  if (g_wnd) PostMessageW(g_wnd, WM_APP_LEARN, 0, 0);
}

// Called from the panel timer: finishes the jog step once the wheel stopped.
void PollLearn() {
  int done = -1;
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    if (g_learnDeck >= 0 && g_learnStep == kStems && g_learnJogUntil && GetTickCount() > g_learnJogUntil) {
      done = g_learnDeck;
      g_learnDeck = -1;
    }
  }
  if (done >= 0) {
    SaveDeckMidi(done);
    Log("MIDI learn finished for deck %d (%zu jog messages)", done + 1, g_midi[done].jog.size());
    if (g_wnd) PostMessageW(g_wnd, WM_APP_LEARN, 0, 0);
  }
}

std::wstring LearnStatus() {
  std::lock_guard<std::mutex> lk(g_midiMx);
  wchar_t b[160];
  if (g_learnDeck < 0) {
    int n = 0;
    for (const DeckMidi& m : g_midi) n += !m.jog.empty();
    const wchar_t* tap = g_modifierTap == 2 ? L"stem on/off" : g_modifierTap == 1 ? L"its rekordbox function" : L"nothing";
    if (n) swprintf(b, 160, L"MIDI: tap a learned pad = %ls; hold it + turn the jog = stem level.", tap);
    else swprintf(b, 160, L"MIDI: press LEARN under a deck to set up pad + jog control.");
  } else if (g_learnStep < kStems) {
    swprintf(b, 160, L"Deck %d: press the controller button for %s ...", g_learnDeck + 1, kStemNames[g_learnStep]);
  } else {
    swprintf(b, 160, L"Deck %d: now turn the jog wheel ...", g_learnDeck + 1);
  }
  return b;
}

void Forward(MidiCtx* ctx, HMIDIIN h, DWORD msg, DWORD_PTR time) {
  reinterpret_cast<MIDICALLBACK*>(ctx->callback)(reinterpret_cast<HDRVR>(h), MIM_DATA, ctx->instance, msg, time);
}

bool Activate(MidiCtx* ctx);
bool TryTakeOver(MidiCtx* ctx);

// Returns true when the message must not reach rekordbox.
bool HandleMidi(MidiCtx* ctx, HMIDIIN port, DWORD msg, DWORD_PTR time) {
  MidiKey key;
  bool pressed;
  int value;
  if (!MidiKeyOf(msg, &key, &pressed, &value)) return false;
  if (ctx != g_replayCtx && !TryTakeOver(ctx)) return false;  // another controller came first: untouched

  int adjDeck = -1, delta = 0, killDeck = -1, killStem = -1;
  bool held[kStems] = {};
  HeldMod replay;
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    if (g_learnDeck >= 0) {  // learning: record and keep the message away from rekordbox
      DeckMidi& m = g_midi[g_learnDeck];
      if (g_learnStep < kStems) {
        bool known = false;
        for (int s = 0; s < g_learnStep; ++s) known |= m.mod[s] == key;
        if (pressed && !known) {
          m.mod[g_learnStep] = key;
          m.hasMod[g_learnStep] = true;
          ++g_learnStep;
          if (g_wnd) PostMessageW(g_wnd, WM_APP_LEARN, 0, 0);
        }
      } else {
        bool isMod = false;
        for (int s = 0; s < kStems; ++s) isMod |= m.mod[s] == key;
        if (!isMod) {
          if (std::find(m.jog.begin(), m.jog.end(), key) == m.jog.end()) m.jog.push_back(key);
          g_learnJogUntil = GetTickCount() + kJogLearnMs;
        }
      }
      return true;
    }
    for (int d = 0; d < kDecks; ++d)
      for (int s = 0; s < kStems; ++s) {
        if (!g_midi[d].hasMod[s] || !(g_midi[d].mod[s] == key)) continue;
        HeldMod& hm = g_held[d][s];
        if (pressed) {  // hold the press back until we know it was a tap
          if (!hm.down) {
            hm = {true, false, msg, time, port, ctx};
            g_jogRemainder[d][s] = 0;  // a new hold starts clean: no fraction left from the last fade
          }
          return true;
        }
        // its press went to rekordbox (it made this controller the active one): so must its release
        if (!hm.down) return false;
        hm.down = false;
        LogJogStats(d, s);
        if (hm.usedJog || g_modifierTap == 0) return true;
        if (g_modifierTap == 2) {  // tap: kill toggle, rekordbox never sees the pad
          killDeck = d, killStem = s;
          goto out;
        }
        replay = hm;  // tap: give rekordbox the press now, the release follows
        goto out;
      }
    for (int d = 0; d < kDecks && adjDeck < 0; ++d) {
      if (std::find(g_midi[d].jog.begin(), g_midi[d].jog.end(), key) == g_midi[d].jog.end()) continue;
      bool any = false;
      for (int s = 0; s < kStems; ++s) any |= held[s] = g_held[d][s].down;
      if (!any) return false;  // no modifier: normal jog
      adjDeck = d;
      delta = (key.status & 0xf0) == 0xb0 ? JogDelta(value) : 0;  // touch notes are only swallowed
      for (int s = 0; s < kStems; ++s)
        if (held[s]) {
          HeldMod& hm = g_held[d][s];
          hm.jogTicks += std::abs(delta);
          if (hm.jogTicks >= kTapJogTolerance) hm.usedJog = true;
        }
      ++g_jogMsgs[d][key.data1];
      g_jogSum[d][key.data1] += delta;
    }
  }
out:
  if (killDeck >= 0) {
    PadTapStem(killDeck, killStem);
    Log("deck %d: %ls %ls by pad tap", killDeck + 1, kStemNames[killStem], g_value[killDeck][killStem] ? L"on" : L"killed");
    return true;
  }
  if (replay.ctx) {
    Forward(replay.ctx, replay.port, replay.pressMsg, replay.pressTime);
    return false;
  }
  if (adjDeck < 0) return false;
  for (int s = 0; s < kStems; ++s)
    if (held[s] && delta) {
      double& rem = g_jogRemainder[adjDeck][s];
      rem += delta * g_jogSens;
      // whole steps now, keep the fraction for the next tick; the epsilon keeps
      // sums like 10 x 0.1 (0.99999...) from losing a step to rounding
      int step = int(rem + (rem > 0 ? 1e-9 : -1e-9));
      rem -= step;
      if (step) SetStemValue(adjDeck, s, std::clamp(g_value[adjDeck][s] + step, 0, R->kIsoSteps));
    }
  return true;
}

void CALLBACK MidiInProcHook(HMIDIIN h, UINT msg, DWORD_PTR inst, DWORD_PTR p1, DWORD_PTR p2) {
  auto ctx = reinterpret_cast<MidiCtx*>(inst);
  if (msg == MIM_DATA) {
    g_lastMidiStamp = DWORD(p2), g_lastMidiTick = GetTickCount64();
    if (g_logMidiIn) Log("MIDI in: %02X %02X %02X", unsigned(p1 & 0xff), unsigned((p1 >> 8) & 0xff), unsigned((p1 >> 16) & 0xff));
  }
  std::lock_guard<std::mutex> lk(g_midiFwdMx);  // HandleMidi's own Forward calls run inside this too
  if (msg == MIM_DATA && HandleMidi(ctx, h, DWORD(p1), p2)) return;
  reinterpret_cast<MIDICALLBACK*>(ctx->callback)(reinterpret_cast<HDRVR>(h), msg, ctx->instance, p1, p2);
}

// ---- MIDI replay: [Midi] Replay=1 lets a local process (tools/memrec.py --replay)
// play controller messages into rekordbox as if the controller had sent them. One
// message per line, hex bytes: "B0 13 7F" goes straight to rekordbox's callback,
// past HandleMidi (plain controller input, no stem modifiers); "C 97 10 7F" takes
// the controller's own path through HandleMidi first (stem pads, jog while a pad
// is held, taps; what StemMixer swallows never reaches rekordbox), so
// tools/stem_check.py can test the stem controls without hands. The pipe is
// local only (PIPE_REJECT_REMOTE_CLIENTS) and writable only by the same user
// (default pipe DACL). Nothing is replayed until rekordbox has opened the controller.
DWORD WINAPI MidiReplayThread(void*) {
  Log("MIDI replay: pipe \\\\.\\pipe\\StemMixerMidi ready");
  for (;;) {
    HANDLE pipe = CreateNamedPipeW(L"\\\\.\\pipe\\StemMixerMidi", PIPE_ACCESS_INBOUND,
                                   PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, 0,
                                   4096, 0, nullptr);
    if (pipe == INVALID_HANDLE_VALUE) {
      Log("MIDI replay: CreateNamedPipe failed (%lu), replay disabled", GetLastError());
      return 0;
    }
    if (ConnectNamedPipe(pipe, nullptr) || GetLastError() == ERROR_PIPE_CONNECTED) {
      std::string line;
      char buf[512];
      DWORD got = 0, sent = 0, dropped = 0;
      while (ReadFile(pipe, buf, sizeof(buf), &got, nullptr) && got) {
        for (DWORD i = 0; i < got; ++i) {
          if (buf[i] != '\n') {
            if (line.size() < 64) line += buf[i];
            continue;
          }
          unsigned b[3] = {};
          const bool viaHandler = line.size() > 2 && (line[0] == 'C' || line[0] == 'c') && line[1] == ' ';
          int n = sscanf_s(line.c_str() + (viaHandler ? 2 : 0), "%x %x %x", &b[0], &b[1], &b[2]);
          line.clear();
          MidiCtx* ctx = g_replayCtx;
          HMIDIIN port = g_replayPort;
          if (n < 2 || b[0] < 0x80 || b[0] > 0xef || b[1] > 0x7f || b[2] > 0x7f || !ctx || !port) {
            ++dropped;
            continue;
          }
          DWORD msg = b[0] | (b[1] << 8) | (b[2] << 16);
          DWORD stamp = g_lastMidiStamp + DWORD(GetTickCount64() - g_lastMidiTick);
          if (g_logMidiIn) Log("MIDI replay%s: %02X %02X %02X", viaHandler ? " (controller path)" : "", b[0], b[1], b[2]);
          std::lock_guard<std::mutex> lk(g_midiFwdMx);  // same lock as MidiInProcHook
          if (!viaHandler || !HandleMidi(ctx, port, msg, stamp)) Forward(ctx, port, msg, stamp);
          ++sent;
        }
      }
      Log("MIDI replay: client done, %lu message(s) sent, %lu dropped%s", sent, dropped,
          g_replayCtx ? "" : " (controller input not open)");
    }
    DisconnectNamedPipe(pipe);
    CloseHandle(pipe);
  }
}

MMRESULT WINAPI HookMidiInOpen(LPHMIDIIN ph, UINT dev, DWORD_PTR cb, DWORD_PTR inst, DWORD flags) {
  MIDIINCAPSW caps{};
  midiInGetDevCapsW(dev, &caps, sizeof(caps));
  // only controllers with a [Controller.*] section go through StemMixer; other ports stay untouched
  std::wstring sec = ControllerFor(caps.szPname);
  bool ours = (flags & CALLBACK_TYPEMASK) == CALLBACK_FUNCTION && cb && !sec.empty();
  if (!ours) {
    Log("MIDI input opened: #%u '%ls' (not handled)", dev, caps.szPname);
    return g_origMidiInOpen(ph, dev, cb, inst, flags);
  }
  auto ctx = new MidiCtx{cb, inst, sec, caps.szPname};  // lives as long as the process; ports are reopened rarely
  MMRESULT r = g_origMidiInOpen(ph, dev, reinterpret_cast<DWORD_PTR>(&MidiInProcHook), reinterpret_cast<DWORD_PTR>(ctx), flags);
  bool active = false;
  if (r == MMSYSERR_NOERROR && ph) ctx->port = *ph, active = Activate(ctx);
  Log("MIDI input opened: #%u '%ls' -> %u (%ls, [%ls])", dev, caps.szPname, r,
      active ? L"pad + jog control active" : L"waiting: another controller came first", sec.c_str());
  return r;
}

// rekordbox opens the controller's output (pad LEDs etc.) separately from its input,
// before or after it; every configured controller's output is remembered and the
// handled controller's one gets the pad LEDs.
// shortcut: two units of the same model share a section, the first output opened wins; match names if that matters.
void PickLedOut() {
  std::wstring sec;
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    sec = g_controller;
  }
  std::lock_guard<std::mutex> lk(g_ledMx);
  HMIDIOUT h = nullptr;
  for (auto& o : g_outs)
    if (!h && !sec.empty() && o.second == sec) h = o.first;
  if (g_midiOut.exchange(h) != h && h) g_ledResend = true;
}

// Makes ctx the handled controller, unless the one handled so far is still plugged
// in (only the first controller works; the same input reopened is that one).
bool Activate(MidiCtx* ctx) {
  std::wstring first;
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    first = g_controllerPort;
  }
  if (!first.empty() && first != ctx->name && InputPresent(first)) return false;
  LoadController(ctx->sec, ctx->name.c_str());
  g_replayCtx = ctx, g_replayPort = ctx->port;
  PickLedOut();
  return true;
}

// A waiting controller sent something: it takes over once the first one is gone, from
// its next message on. Checked at most once a second, on a worker thread: the device
// list is winmm too, and winmm calls from inside a MIDI callback can deadlock.
bool TryTakeOver(MidiCtx* ctx) {
  static std::atomic<ULONGLONG> lastCheck{0};
  static std::atomic<bool> checking{false};
  ULONGLONG now = GetTickCount64();
  if (now - lastCheck < 1000 || checking.exchange(true)) return false;
  lastCheck = now;
  auto check = [](LPVOID p) -> DWORD {
    auto c = static_cast<MidiCtx*>(p);
    if (Activate(c)) Log("MIDI: '%ls' took over the stem control ([%ls])", c->name.c_str(), c->sec.c_str());
    checking = false;
    return 0;
  };
  if (!QueueUserWorkItem(check, ctx, WT_EXECUTEDEFAULT)) checking = false;
  return false;
}

MMRESULT WINAPI HookMidiOutOpen(LPHMIDIOUT ph, UINT dev, DWORD_PTR cb, DWORD_PTR inst, DWORD flags) {
  MMRESULT r = g_origMidiOutOpen(ph, dev, cb, inst, flags);
  MIDIOUTCAPSW caps{};
  midiOutGetDevCapsW(dev, &caps, sizeof(caps));
  std::wstring sec = r == MMSYSERR_NOERROR && ph ? ControllerFor(caps.szPname) : L"";
  if (!sec.empty()) {
    {
      std::lock_guard<std::mutex> lk(g_ledMx);
      g_outs.emplace_back(*ph, sec);
    }
    PickLedOut();
  }
  Log("MIDI output opened: #%u '%ls' -> %u%s", dev, caps.szPname, r,
      sec.empty() ? " (not handled)" : g_midiOut == *ph ? " (pad LEDs)" : " (pad LEDs once its controller is handled)");
  return r;
}

// Forget rekordbox's handle before it becomes invalid (controller unplugged, MIDI
// settings changed), so UpdatePadLeds never sends to a closed or reused handle.
MMRESULT WINAPI HookMidiOutClose(HMIDIOUT h) {
  HMIDIOUT expected = h;
  bool ours;
  {
    std::lock_guard<std::mutex> lk(g_ledMx);  // waits for an LED update in flight on h
    ours = g_midiOut.compare_exchange_strong(expected, nullptr);
    g_outs.erase(std::remove_if(g_outs.begin(), g_outs.end(), [h](auto& o) { return o.first == h; }), g_outs.end());
  }
  if (ours) Log("MIDI output closed (pad LEDs off until it reopens)");
  return g_origMidiOutClose(h);
}

// ---- pad LEDs: a stem modifier pad is lit while its stem is IN (see g_out)
//
// DDJ-FLX4 pad lights are on/off only: rekordbox itself sends just 7F (lit) and
// 00 (off) on the pad's own note (DDJ-FLX4.midi.csv: PAD FX1 pad 1 in and out =
// 9010 on deck channel 7, i.e. 97 10). StemMixer sends the same messages for the
// learned modifier pads and drops rekordbox's own LED messages for them, so the
// two do not overwrite each other.
bool IsLedKey(uint8_t status, uint8_t data1) {
  if (!g_padLeds) return false;
  std::lock_guard<std::mutex> lk(g_midiMx);
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s)
      if (g_midi[d].hasMod[s] && (g_midi[d].mod[s].status & 0x0f) == (status & 0x0f) && g_midi[d].mod[s].data1 == data1 &&
          (g_midi[d].mod[s].status & 0xf0) == 0x90)
        return true;
  return false;
}

MMRESULT WINAPI HookMidiOutShortMsg(HMIDIOUT h, DWORD msg) {
  if (h == g_midiOut && (msg & 0xe0) == 0x80) {  // note on/off only: meters would flood the log
    if (g_logMidiOut) Log("MIDI out: %02X %02X %02X", msg & 0xff, (msg >> 8) & 0xff, (msg >> 16) & 0xff);
    if (IsLedKey(uint8_t(msg), uint8_t(msg >> 8))) return MMSYSERR_NOERROR;  // our pad LED: rekordbox's value is dropped
  }
  return g_origMidiOutShortMsg(h, msg);
}

// Called every 50 ms on the UI thread: sends changed pad LEDs, and all of them
// once a second in case a pad-mode switch or rekordbox reset the controller's lights.
void UpdatePadLeds() {
  static unsigned tick;
  if (!g_padLeds || !g_origMidiOutShortMsg) return;
  std::lock_guard<std::mutex> sendLk(g_ledMx);  // rekordbox cannot close the output meanwhile
  HMIDIOUT out = g_midiOut;
  if (!out) return;
  bool all = ++tick % 20 == 0 || g_ledResend.exchange(false);
  MidiKey keys[kDecks][kStems];
  bool has[kDecks][kStems];
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    for (int d = 0; d < kDecks; ++d)
      for (int s = 0; s < kStems; ++s) keys[d][s] = g_midi[d].mod[s], has[d][s] = g_midi[d].hasMod[s];
  }
  // Re-learned keys: darken the pads StemMixer no longer drives first, then light the
  // current ones, so two stems swapping pads cannot darken each other's new pad.
  static MidiKey prev[kDecks][kStems];  // key each LED was last driven on
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s) {
      MidiKey k = has[d][s] ? keys[d][s] : MidiKey{};
      if (k == prev[d][s]) continue;
      if ((prev[d][s].status & 0xf0) == 0x90) g_origMidiOutShortMsg(out, prev[d][s].status | (prev[d][s].data1 << 8));
      prev[d][s] = k;
      g_ledSent[d][s] = -1;
    }
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s) {
      if (!has[d][s] || (keys[d][s].status & 0xf0) != 0x90) continue;
      bool exists = g_fourStems || s != 2;  // no BASS stem in 3-stem mode
      int v = exists && !g_out[d][s] ? 0x7f : 0;  // lit while IN
      if (!all && v == g_ledSent[d][s]) continue;
      if (g_logMidiOut && v != g_ledSent[d][s]) Log("LED out: deck %d %ls %02X %02X %02X", d + 1, kStemNames[s], keys[d][s].status, keys[d][s].data1, v);
      g_origMidiOutShortMsg(out, keys[d][s].status | (keys[d][s].data1 << 8) | (v << 16));
      g_ledSent[d][s] = v;
    }
}

// Redirects one rekordbox import slot, but only while it still holds the live winmm export.
bool PatchIat(uint32_t rva, const char* name, void* hook, void** orig) {
  if (!Has(rva)) {
    Log("%s hook disabled: not ported for rekordbox %s", name, R->versionName);
    return false;
  }
  auto slot = reinterpret_cast<void**>(g_base + rva);
  void* real = reinterpret_cast<void*>(GetProcAddress(GetModuleHandleW(L"winmm.dll"), name));
  if (!real || *slot != real) return false;
  DWORD old;
  if (!VirtualProtect(slot, sizeof(*slot), PAGE_READWRITE, &old)) return false;
  *orig = *slot;
  *slot = hook;
  VirtualProtect(slot, sizeof(*slot), old, &old);
  return true;
}

bool InstallMidiHook() {
  if (!PatchIat(R->kRvaIatMidiInOpen, "midiInOpen", reinterpret_cast<void*>(&HookMidiInOpen),
                reinterpret_cast<void**>(&g_origMidiInOpen)))
    return false;
  // output side (pad LEDs) is optional: input control works without it
  bool open = PatchIat(R->kRvaIatMidiOutOpen, "midiOutOpen", reinterpret_cast<void*>(&HookMidiOutOpen),
                       reinterpret_cast<void**>(&g_origMidiOutOpen));
  bool send = open && PatchIat(R->kRvaIatMidiOutShortMsg, "midiOutShortMsg", reinterpret_cast<void*>(&HookMidiOutShortMsg),
                               reinterpret_cast<void**>(&g_origMidiOutShortMsg));
  // without the close hook a re-plugged controller could get LEDs on a stale handle
  bool close = send && PatchIat(R->kRvaIatMidiOutClose, "midiOutClose", reinterpret_cast<void*>(&HookMidiOutClose),
                                reinterpret_cast<void**>(&g_origMidiOutClose));
  if (!send) Log("midiOut hooks failed - pad LED feedback disabled");
  else if (!close) Log("midiOutClose hook failed - pad LEDs may go to a stale handle after a re-plug");
  return true;
}

// ---------------------------------------------------------------- deck state (reader)
//
// Shared memory for the Node package (node/) and tools/deckstate.py: layout and
// seqlock rules in deckstate.h. Here the block is created, stamped, and written
// by DeckStateThread, the only writer of the deck fields.

HANDLE g_deckStateMapping = nullptr;
HANDLE g_deckStateWriter = nullptr;
DeckStateBlock* g_deckState = nullptr;

// One writer per session. Launching rekordbox while it runs starts a second
// rekordbox.exe that loads this DLL and exits a few seconds later; without the
// writer mutex it would zero the live block (leaving seq odd for good if that
// lands inside a publish) and publish empty decks until it exits. The mutex,
// not ERROR_ALREADY_EXISTS on the mapping, decides: a Node reader keeps the
// mapping alive across rekordbox restarts, and a crashed writer leaves the
// mutex abandoned, which the next writer simply takes over. Called on UiThread,
// which lives as long as the process, so the mutex stays owned.
void CreateDeckStateMapping() {
  static bool logged = false;  // tried again every second
  g_deckStateWriter = CreateMutexW(nullptr, FALSE, kDeckStateWriterMutexName);
  if (!g_deckStateWriter) {
    if (!logged) Log("deck state: CreateMutexW failed (%lu)", GetLastError());
    logged = true;
    return;
  }
  DWORD w = WaitForSingleObject(g_deckStateWriter, 0);
  if (w != WAIT_OBJECT_0 && w != WAIT_ABANDONED) {
    if (!logged) Log("deck state: another StemMixer already publishes - this instance stays read-only until it ends");
    logged = true;
    CloseHandle(g_deckStateWriter);
    g_deckStateWriter = nullptr;
    return;
  }
  g_deckStateMapping =
      CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0, kDeckStateMappingSize, kDeckStateMappingName);
  const bool existed = GetLastError() == ERROR_ALREADY_EXISTS;
  if (!g_deckStateMapping) {
    Log("deck state: CreateFileMappingW failed (%lu)", GetLastError());
    return;
  }
  g_deckState = static_cast<DeckStateBlock*>(MapViewOfFile(g_deckStateMapping, FILE_MAP_WRITE, 0, 0, kDeckStateMappingSize));
  if (!g_deckState) {
    Log("deck state: MapViewOfFile failed (%lu)", GetLastError());
    CloseHandle(g_deckStateMapping);
    g_deckStateMapping = nullptr;
    return;
  }
  if (existed) {
    // Kept alive by a reader (or a crashed writer's leftovers): never zero it
    // under the reader; only make seq even again in case the last writer died
    // mid-publish, then the next publish overwrites the payload.
    if (g_deckState->seq & 1) InterlockedIncrement(&g_deckState->seq);
  } else {
    memset(g_deckState, 0, kDeckStateMappingSize);
  }
  g_deckState->magic = kDeckStateMagic;
  g_deckState->version = kDeckStateVersion;
  Log("deck state: shared memory ready%s", existed ? " (mapping already open by a reader)" : "");
}

// The mixer values (trim/EQ/faders/crossfader) live in JUCE components that are
// only reachable through the main window's peer, and DeckStateThread may not
// touch HWNDs (Architecture). So UiThread resolves the components on its 250 ms
// tick and the writer only SafeReads them, re-checking every class vtable
// before each read: a stale pointer after a mixer rebuild reads invalid instead
// of publishing a stray double.

struct MixerTargets {
  char* channel[kDecks];  // MixerControlComp: trim at R->kTrimValue
  char* eq[kDecks];       // EqControlComp: R->kEqHi/Mid/LowValue
  char* fader[kDecks];    // ChannelFaderComp: R->kChannelFaderValue
  char* crossfader;       // CrossFaderComp: R->kCrossfaderValue
  char* cfx;              // RbxCfxControlBehavior: float per channel at R->kCfxValues
};

MixerTargets g_mixer = {};
std::mutex g_mixerMx;
char* g_mixerPanel = nullptr;  // UI thread only
char* g_cfxPanel = nullptr;    // UI thread only

uintptr_t Vtbl(const void* p) {
  uintptr_t vt = 0;
  if (!p || !SafeRead(static_cast<const char*>(p), &vt)) return 0;
  return vt;
}

bool VtblIs(const void* p, uint32_t rva) { return p && Has(rva) && Vtbl(p) == g_base + rva; }

// Deepest component whose direct children include both a mixer channel and the
// crossfader: MixerControlPanel.
char* FindMixerPanel(char* comp, int depth) {
  if (!comp || depth > 40) return nullptr;
  std::vector<char*> kids(512);
  kids.resize(Children(comp, kids.data(), int(kids.size())));
  bool channel = false, crossfader = false;
  for (char* k : kids) {
    channel |= VtblIs(k, R->kRvaMixerControlCompVtbl);
    crossfader |= VtblIs(k, R->kRvaCrossFaderCompVtbl);
  }
  if (channel && crossfader) return comp;
  for (char* k : kids)
    if (char* p = FindMixerPanel(k, depth + 1)) return p;
  return nullptr;
}

// Panel children come in deck order: MixerControlComp (its child named
// PartIsoControlComp<N> says which deck), then its LevelMeter, then that
// deck's ChannelFaderComp; the crossfader is a later direct child. Recorded
// order (work/rec/20261127-232537-replay, panel 0x24dc5444980, 21 children):
// 3 MixerControlComp(688,26) 4 LevelMeter@djplay 5 ChannelFaderComp(694,186)
// 7 MixerControlComp(740,26) 8 LevelMeter 9 ChannelFaderComp(746,186) ...
MixerTargets ResolveMixerTargets(char* panel) {
  MixerTargets t = {};
  std::vector<char*> kids(512);
  kids.resize(Children(panel, kids.data(), int(kids.size())));
  int pending = -1;
  for (char* k : kids) {
    uintptr_t vt = Vtbl(k);
    if (vt == g_base + R->kRvaMixerControlCompVtbl) {
      std::vector<char*> sub(64);
      sub.resize(Children(k, sub.data(), int(sub.size())));
      for (char* s : sub) {
        const char* nm = nullptr;
        int d = -1;
        if (SafeRead(s + R->kName, &nm) && SafePrefixIndex(nm, R->kPartIsoCompPrefix, &d) && d >= 0 && d < kDecks) {
          t.channel[d] = k;
          pending = d;
          for (char* s2 : sub)
            if (VtblIs(s2, R->kRvaEqControlCompVtbl)) t.eq[d] = s2;
          break;
        }
      }
    } else if (vt == g_base + R->kRvaChannelFaderCompVtbl) {
      if (pending >= 0) t.fader[pending] = k;
    } else if (vt == g_base + R->kRvaCrossFaderCompVtbl) {
      t.crossfader = k;
    }
  }
  return t;
}

// First component carrying the given class vtable (depth-first).
char* FindByVtbl(char* comp, uint32_t rva, int depth) {
  if (!comp || depth > 40) return nullptr;
  if (VtblIs(comp, rva)) return comp;
  std::vector<char*> kids(512);
  kids.resize(Children(comp, kids.data(), int(kids.size())));
  for (char* k : kids)
    if (char* p = FindByVtbl(k, rva, depth + 1)) return p;
  return nullptr;
}

// The CFX knobs live in the one RbxCfxControlBehavior the COLOR FX panel
// (CFXPanel) owns at kCfxPanelBehavior, not in the mixer panel.
char* ResolveCfx(char* top) {
  if (!Has(R->kRvaCfxPanelVtbl) || !Has(R->kCfxPanelBehavior) || !Has(R->kRvaCfxControlBehaviorVtbl)) return nullptr;
  if (!VtblIs(g_cfxPanel, R->kRvaCfxPanelVtbl)) {
    // A layout without the COLOR FX panel has none to find: walk the whole tree only
    // every 8th tick (2 s) then, not on every 250 ms tick.
    static int skip = 0;
    if (skip > 0) {
      --skip;
      return nullptr;
    }
    g_cfxPanel = FindByVtbl(top, R->kRvaCfxPanelVtbl, 0);
    if (!g_cfxPanel) skip = 7;
  }
  char* beh = nullptr;
  if (!g_cfxPanel || !SafeRead(g_cfxPanel + R->kCfxPanelBehavior, &beh)) return nullptr;
  return VtblIs(beh, R->kRvaCfxControlBehaviorVtbl) ? beh : nullptr;
}

void RefreshMixerTargets() {
  if (!g_owner) return;
  auto peer = reinterpret_cast<char*>(GetWindowLongPtrW(g_owner, R->kPeerFromHwnd));
  char* top = nullptr;
  if (!peer || !SafeRead(peer + R->kPeerComponent, &top)) top = nullptr;
  MixerTargets t = {};
  // mixer values not ported for this build: nothing to resolve, no tree walk every tick
  if (Has(R->kRvaMixerControlCompVtbl) && Has(R->kRvaCrossFaderCompVtbl)) {
    if (!VtblIs(g_mixerPanel, R->kRvaMixerPanelVtbl)) g_mixerPanel = top ? FindMixerPanel(top, 0) : nullptr;
    if (g_mixerPanel) t = ResolveMixerTargets(g_mixerPanel);
  }
  if (top) t.cfx = ResolveCfx(top);
  std::lock_guard<std::mutex> lk(g_mixerMx);
  g_mixer = t;
}

volatile LONG g_deckStateStop = 0;
HANDLE g_deckStateThread = nullptr;

// One snapshot of every published field, built off to the side and copied into
// the mapping between the seqlock's increments.
void PublishDeckState() {
  if (!g_deckState) return;
  DeckStateBlock blk = {};
  blk.magic = kDeckStateMagic;
  blk.version = kDeckStateVersion;
  blk.deckCount = uint32_t(ReadDeckCount());

  MixerTargets mx;
  {
    std::lock_guard<std::mutex> lk(g_mixerMx);
    mx = g_mixer;
  }

  void* players[kDecks] = {};
  {
    std::lock_guard<std::mutex> lk(g_mx);
    for (void* g : g_graphs) {
      void* p[kDecks];
      int n = GraphPlayers(g, p, kDecks);
      for (int d = 0; d < n && d < kDecks; ++d)
        if (!players[d]) players[d] = p[d];
    }
  }

  for (int d = 0; d < kDecks; ++d) {
    DeckState& ds = blk.deck[d];
    void* iface = players[d];
    if (iface) {
      char* posObj = nullptr;
      if (Has(R->kIfacePositionObj) && SafeRead(static_cast<char*>(iface) + R->kIfacePositionObj, &posObj) && posObj) {
        double sec = 0;
        if (Has(R->kPositionSeconds) && SafeRead(posObj + R->kPositionSeconds, &sec)) {
          ds.positionSec = sec;
          ds.valid |= kDsValidPosition;
        }
        double bpm = 0;
        if (Has(R->kBehaviorBpm) && SafeRead(posObj + R->kBehaviorBpm, &bpm)) {
          ds.bpm = bpm;
          ds.valid |= kDsValidBpm;
        }
        float ratio = 0;
        if (Has(R->kBehaviorTempoRatio) && SafeRead(posObj + R->kBehaviorTempoRatio, &ratio)) {
          ds.pitchPercent = double(ratio) * 100.0;
          ds.valid |= kDsValidPitch;
        }
        // playing = audio running: unlike the play button it clears when the
        // track has played to its end (kBehaviorAudioRunning).
        uint8_t running = 0;
        if (Has(R->kBehaviorAudioRunning) && SafeRead(posObj + R->kBehaviorAudioRunning, &running)) {
          ds.playing = running ? 1u : 0u;
          ds.valid |= kDsValidPlaying;
        }
      }
      char* state = nullptr;
      if (Has(R->kIfacePlayerState) && SafeRead(static_cast<char*>(iface) + R->kIfacePlayerState, &state) && state) {
        uint8_t playing = 0;
        if (!(ds.valid & kDsValidPlaying) && Has(R->kPlayerStatePlaying) &&
            SafeRead(state + R->kPlayerStatePlaying, &playing)) {
          // fallback: the play button, for a build without kBehaviorAudioRunning
          ds.playing = playing ? 1u : 0u;
          ds.valid |= kDsValidPlaying;
        }
        // contentId without the DB: the UiPlayer keeps the djmdContent.ID of
        // the loaded file from load to unload (kUiPlayerContentId). Not the
        // PlayHistoryManager copy: that one is zeroed once the track has
        // played for the history time. state+0x30 is 0 while a deck has no
        // track and unload writes 0, so only a non-zero id counts as found.
        char* ui = nullptr;
        uint32_t id = 0;
        if (Has(R->kPlayerStateUiPlayer) && Has(R->kUiPlayerContentId) &&
            SafeRead(state + R->kPlayerStateUiPlayer, &ui) && ui &&
            SafeRead(ui + R->kUiPlayerContentId, &id) && id) {
          ds.contentId = id;
          ds.valid |= kDsValidContentId;
        }
      }
    }

    // Mixer values: only while the cached component still carries its class
    // vtable, and only when its read succeeds. The fields are doubles in the
    // components, floats in DeckState.
    double v = 0;
    if (VtblIs(mx.channel[d], R->kRvaMixerControlCompVtbl) && Has(R->kTrimValue) && SafeRead(mx.channel[d] + R->kTrimValue, &v)) {
      ds.trim = float(v);
      ds.valid |= kDsValidTrim;
    }
    if (VtblIs(mx.eq[d], R->kRvaEqControlCompVtbl)) {
      if (Has(R->kEqHiValue) && SafeRead(mx.eq[d] + R->kEqHiValue, &v)) {
        ds.eqHi = float(v);
        ds.valid |= kDsValidEqHi;
      }
      if (Has(R->kEqMidValue) && SafeRead(mx.eq[d] + R->kEqMidValue, &v)) {
        ds.eqMid = float(v);
        ds.valid |= kDsValidEqMid;
      }
      if (Has(R->kEqLowValue) && SafeRead(mx.eq[d] + R->kEqLowValue, &v)) {
        ds.eqLow = float(v);
        ds.valid |= kDsValidEqLow;
      }
    }
    if (VtblIs(mx.fader[d], R->kRvaChannelFaderCompVtbl) && Has(R->kChannelFaderValue) && SafeRead(mx.fader[d] + R->kChannelFaderValue, &v)) {
      ds.fader = float(v);
      ds.valid |= kDsValidFader;
    }
    // CFX: one float per mixer channel; channel d = deck d like the rest of
    // the mixer values.
    float cfx = 0;
    if (VtblIs(mx.cfx, R->kRvaCfxControlBehaviorVtbl) && Has(R->kCfxValues) &&
        SafeRead(mx.cfx + R->kCfxValues + 4 * d, &cfx)) {
      ds.cfx = cfx;
      ds.valid |= kDsValidCfx;
    }
    for (int s = 0; s < kStems; ++s) ds.stems[s] = float(g_value[d][s]) / float(R->kIsoSteps);
    ds.valid |= kDsValidStems;
  }

  double xf = 0;
  if (VtblIs(mx.crossfader, R->kRvaCrossFaderCompVtbl) && Has(R->kCrossfaderValue) && SafeRead(mx.crossfader + R->kCrossfaderValue, &xf)) {
    blk.crossfader = float(xf);
    blk.validGlobal |= kDsValidCrossfader;
  }

  InterlockedIncrement(&g_deckState->seq);  // odd: writing
  MemoryBarrier();
  // Copy everything except the seqlock counter itself: magic + version before
  // it, deckCount .. end after it. (The first version copied [0, deckCount),
  // which overwrote seq with 0 on every update, so seq stayed odd and no reader
  // ever got a snapshot; it also skipped deckCount. The mock publisher has its
  // own writer, so only the live check (tools/live_check.py) could see this.)
  static_assert(offsetof(DeckStateBlock, seq) + sizeof(long) == offsetof(DeckStateBlock, deckCount), "seq sits right before deckCount");
  memcpy(g_deckState, &blk, offsetof(DeckStateBlock, seq));
  memcpy(reinterpret_cast<char*>(g_deckState) + offsetof(DeckStateBlock, deckCount),
         reinterpret_cast<const char*>(&blk) + offsetof(DeckStateBlock, deckCount),
         sizeof(DeckStateBlock) - offsetof(DeckStateBlock, deckCount));
  MemoryBarrier();
  InterlockedIncrement(&g_deckState->seq);  // even: stable
}

// No Log() inside the loop: DllMain's detach holds the loader lock while it
// waits for this thread, and Log takes the heap for _wfopen/fprintf.
DWORD WINAPI DeckStateThread(void*) {
  Log("deck state: writer thread running");
  while (!g_deckStateStop) {
    PublishDeckState();
    Sleep(5);
  }
  return 0;
}

// UiThread. Tried again from its timer: after a quick restart the old rekordbox may still
// hold the writer mutex, and without a writer LEDroom would see no decks until the next start.
void StartDeckState() {
  if (g_deckStateWriter) return;
  CreateDeckStateMapping();  // after InstallHooks (DllMain only spawns UiThread on success)
  if (!g_deckState) return;
  g_deckStateThread = CreateThread(nullptr, 0, DeckStateThread, nullptr, 0, nullptr);
  if (!g_deckStateThread) Log("deck state: CreateThread failed (%lu)", GetLastError());
}

void FollowOwnerWindow();

LRESULT CALLBACK WndProc(HWND h, UINT m, WPARAM w, LPARAM l) {
  switch (m) {
    case WM_VSCROLL: {
      HWND c = reinterpret_cast<HWND>(l);
      for (int d = 0; d < kDecks; ++d)
        for (int s = 0; s < kStems; ++s)
          if (g_slider[d][s] == c) {
            int pos = R->kIsoSteps - int(SendMessageW(c, TBM_GETPOS, 0, 0));
            if (pos != g_value[d][s]) {
              g_value[d][s] = pos;
              ApplyStem(d, s);
            }
            wchar_t buf[32];
            FormatValue(pos, buf, 32);
            SetWindowTextW(g_label[d][s], buf);
          }
      return 0;
    }
    case WM_COMMAND: {
      int id = LOWORD(w);
      if (id >= 1000 && id < 1000 + kDecks) {  // reset deck
        int d = id - 1000;
        for (int s = 0; s < kStems; ++s) {
          g_value[d][s] = R->kIsoUnity;
          SyncControl(d, s);
        }
        ApplyDeck(d);
      } else if (id >= 3000 && id < 3000 + kDecks) {  // MIDI learn for a deck
        StartLearn(id - 3000);
        for (int d = 0; d < kDecks; ++d) InvalidateRect(GetDlgItem(h, 3000 + d), nullptr, FALSE);
      } else if (id >= 2000 && id < 2000 + kDecks * kStems) {  // stem name: toggle kill
        int d = (id - 2000) / kStems, s = (id - 2000) % kStems;
        g_value[d][s] = g_value[d][s] == 0 ? R->kIsoUnity : 0;
        SyncControl(d, s);
        ApplyStem(d, s);
      }
      return 0;
    }
    case WM_APP_SYNC:
      SyncControl(int(w), int(l));
      return 0;
    case WM_APP_LEARN:
      SetWindowTextW(g_midiStatus, LearnStatus().c_str());
      for (int d = 0; d < kDecks; ++d) InvalidateRect(GetDlgItem(h, 3000 + d), nullptr, FALSE);
      return 0;
    case WM_TIMER:
      FollowOwnerWindow();
      if (g_timerTicks == 40 && g_wmImport && g_ownerProc) PostMessageW(g_owner, g_wmImport, 1, 0);  // ~10 s in: check [Import] Playlist
      PollTrackChanges();
      RefreshDeckCount();
      RefreshMixerTargets();
      PollLearn();
      CheckQuietHidden();
      if (++g_timerTicks % 4 == 0) {  // about once a second
        ReapplyLevels();
        StartDeckState();
      }
      return 0;
    case WM_HOTKEY:
      ShowWindow(h, IsWindowVisible(h) ? SW_HIDE : SW_SHOWNOACTIVATE);
      return 0;
    case WM_CTLCOLORSTATIC:
    case WM_CTLCOLORBTN: {
      HDC dc = reinterpret_cast<HDC>(w);
      SetBkColor(dc, kBg);
      SetTextColor(dc, kText);
      return reinterpret_cast<LRESULT>(g_bg);
    }
    case WM_DRAWITEM: {
      auto di = reinterpret_cast<DRAWITEMSTRUCT*>(l);
      int id = int(di->CtlID);
      COLORREF col = RGB(70, 70, 76);
      bool kill = false;
      if (id >= 2000 && id < 2000 + kDecks * kStems) {
        int d = (id - 2000) / kStems, s = (id - 2000) % kStems;
        kill = g_value[d][s] == 0;
        col = kill ? RGB(60, 60, 60) : kStemColor[s];
      } else if (id >= 3000 && id < 3000 + kDecks && g_learnDeck == id - 3000) {
        col = RGB(200, 120, 30);  // learning this deck
      }
      HBRUSH br = CreateSolidBrush(col);
      FillRect(di->hDC, &di->rcItem, br);
      DeleteObject(br);
      SetBkMode(di->hDC, TRANSPARENT);
      SetTextColor(di->hDC, kill ? RGB(140, 140, 140) : RGB(15, 15, 15));
      if (id < 2000 || id >= 3000) SetTextColor(di->hDC, kText);
      SelectObject(di->hDC, g_fontBold);
      wchar_t t[32];
      GetWindowTextW(di->hwndItem, t, 32);
      DrawTextW(di->hDC, t, -1, &di->rcItem, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
      return TRUE;
    }
    case WM_EXITSIZEMOVE: {  // remember where the user put the panel
      RECT r;
      GetWindowRect(h, &r);
      wchar_t v[16];
      swprintf(v, 16, L"%ld", r.left);
      WritePrivateProfileStringW(L"Window", L"X", v, g_iniPath);
      swprintf(v, 16, L"%ld", r.top);
      WritePrivateProfileStringW(L"Window", L"Y", v, g_iniPath);
      return 0;
    }
    case WM_CLOSE:
      ShowWindow(h, SW_HIDE);
      return 0;
  }
  return DefWindowProcW(h, m, w, l);
}

// True for a JUCE window with the mixer in it: rekordbox's main window, not a detached one.
bool HasMixer(HWND h) {
  auto peer = reinterpret_cast<char*>(GetWindowLongPtrW(h, R->kPeerFromHwnd));
  char* top = nullptr;
  return peer && SafeRead(peer + R->kPeerComponent, &top) && FindMixerPanel(top, 0);
}

// The largest window, but one with the mixer before any larger one without it.
HWND FindRekordboxMainWindow() {
  struct Ctx { DWORD pid; HWND best; LONG area; } ctx{GetCurrentProcessId(), nullptr, 0};
  EnumWindows(
      [](HWND h, LPARAM p) -> BOOL {
        auto c = reinterpret_cast<Ctx*>(p);
        DWORD pid;
        GetWindowThreadProcessId(h, &pid);
        if (pid != c->pid || !IsWindowVisible(h) || h == g_wnd) return TRUE;
        RECT r;
        GetWindowRect(h, &r);
        LONG a = (r.right - r.left) * (r.bottom - r.top);
        if (a > 800 * 500 && HasMixer(h)) a += 1 << 28;  // more than any screen has pixels
        if (a > c->area) { c->area = a; c->best = h; }
        return TRUE;
      },
      reinterpret_cast<LPARAM>(&ctx));
  return ctx.area > 800 * 500 ? ctx.best : nullptr;
}

// rekordbox (7.2.19 and 7.2.20) replaces its first big window (the one UiThread finds) a few
// seconds after start. The subclass dies with it, and so would the watch-folder
// imports and waveform repaints posted to it. So when g_owner is gone or hidden,
// find the main window again, subclass it, re-create the strips (owned popups
// must be created with their owner to follow it in the z-order) and re-own the
// panel. A window without the mixer (a large detached one was found first) is also left,
// every 5 s, once one with the mixer is there.
void FollowOwnerWindow() {
  const bool alive = IsWindow(g_owner) && IsWindowVisible(g_owner);
  if (alive && (g_mixerPanel || g_timerTicks % 20)) return;
  HWND owner = FindRekordboxMainWindow();
  if (!owner || owner == g_owner || (alive && !HasMixer(owner))) return;
  HWND old = g_owner;
  g_owner = owner;
  bool ok = SubclassOwner();
  if (g_wnd) SetWindowLongPtrW(g_wnd, GWLP_HWNDPARENT, reinterpret_cast<LONG_PTR>(owner));
  if (g_strip[0]) CreateStripWindows();
  Log("rekordbox main window changed %p -> %p%s", old, owner, ok ? "" : " (subclass failed)");
}

DWORD WINAPI UiThread(void*) {
  StartDeckState();
  // Wait for the main rekordbox window (skips the splash screen by size).
  HWND owner = nullptr;
  while (!(owner = FindRekordboxMainWindow())) Sleep(500);
  g_owner = owner;
  Log("rekordbox main window %p", owner);
  InstallWaveRefresh();
  StartQuietImports();
  StartWatchFolders();
  StartRequestPipe();
  if (g_midiReplay) CloseHandle(CreateThread(nullptr, 0, MidiReplayThread, nullptr, 0, nullptr));

  INITCOMMONCONTROLSEX icc{sizeof(icc), ICC_BAR_CLASSES};
  InitCommonControlsEx(&icc);
  g_bg = CreateSolidBrush(kBg);
  g_font = CreateFontW(-12, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");
  g_fontBold = CreateFontW(-12, 0, 0, 0, FW_BOLD, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");
  g_fontTiny = CreateFontW(-10, 0, 0, 0, FW_BOLD, 0, 0, 0, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");

  WNDCLASSW wc{};
  wc.lpfnWndProc = WndProc;
  wc.hInstance = g_self;
  wc.hbrBackground = g_bg;
  wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
  wc.lpszClassName = L"StemMixerPanel";
  RegisterClassW(&wc);

  const int deckW = kDeckW, ch = kPanelH;
  RECT rc{0, 0, kMargin * 2 + kDecks * deckW + (kDecks - 1) * kDeckGap, ch};
  const DWORD style = kPanelStyle;
  AdjustWindowRectEx(&rc, style, FALSE, WS_EX_TOOLWINDOW);
  RECT orc;
  GetWindowRect(owner, &orc);
  int x = orc.right - (rc.right - rc.left) - 40, y = orc.top + 120;
  x = GetPrivateProfileIntW(L"Window", L"X", x, g_iniPath);
  y = GetPrivateProfileIntW(L"Window", L"Y", y, g_iniPath);

  g_wnd = CreateWindowExW(WS_EX_TOOLWINDOW, wc.lpszClassName, L"Stem Mixer  (Ctrl+Alt+S)", style, x, y,
                          rc.right - rc.left, rc.bottom - rc.top, owner, nullptr, g_self, nullptr);

  for (int d = 0; d < kDecks; ++d) {
    int dx = kMargin + d * (deckW + kDeckGap);
    wchar_t t[16];
    swprintf(t, 16, L"DECK %d", d + 1);
    g_deckTitle[d] = CreateWindowW(L"STATIC", t, WS_CHILD | WS_VISIBLE | SS_CENTER, dx, kMargin, deckW, 22, g_wnd, nullptr, g_self, nullptr);
    SendMessageW(g_deckTitle[d], WM_SETFONT, reinterpret_cast<WPARAM>(g_fontBold), TRUE);
    g_deckCtl[d].push_back(g_deckTitle[d]);
    for (int s = 0; s < kStems; ++s) {
      int sx = dx + s * kColW;
      int y0 = kMargin + 22 + 6;
      HWND b = CreateWindowW(L"BUTTON", kStemNames[s], WS_CHILD | WS_VISIBLE | BS_OWNERDRAW, sx + 2, y0, kColW - 4, 22, g_wnd,
                             reinterpret_cast<HMENU>(INT_PTR(2000 + d * kStems + s)), g_self, nullptr);
      g_deckCtl[d].push_back(b);
      HWND sl = CreateWindowW(TRACKBAR_CLASSW, L"", WS_CHILD | WS_VISIBLE | TBS_VERT | TBS_BOTH | TBS_NOTICKS, sx + (kColW - 30) / 2,
                              y0 + 22 + 4, 30, kSliderH, g_wnd, nullptr, g_self, nullptr);
      SendMessageW(sl, TBM_SETRANGE, FALSE, MAKELPARAM(0, R->kIsoSteps));
      SendMessageW(sl, TBM_SETPAGESIZE, 0, 16);
      SendMessageW(sl, TBM_SETLINESIZE, 0, 4);
      g_slider[d][s] = sl;
      g_label[d][s] = CreateWindowW(L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_CENTER, sx, y0 + 22 + 4 + kSliderH + 4, kColW, 18, g_wnd,
                                    nullptr, g_self, nullptr);
      SendMessageW(g_label[d][s], WM_SETFONT, reinterpret_cast<WPARAM>(g_font), TRUE);
      g_deckCtl[d].push_back(sl);
      g_deckCtl[d].push_back(g_label[d][s]);
      SyncControl(d, s);
    }
    int by = ch - kMargin - 18 - 8 - 24, half = deckW / 2;
    HWND rst = CreateWindowW(L"BUTTON", L"RESET", WS_CHILD | WS_VISIBLE | BS_OWNERDRAW, dx + 2, by, half - 4, 24, g_wnd,
                             reinterpret_cast<HMENU>(INT_PTR(1000 + d)), g_self, nullptr);
    g_deckCtl[d].push_back(rst);
    HWND learn = CreateWindowW(L"BUTTON", L"MIDI LEARN", WS_CHILD | WS_VISIBLE | BS_OWNERDRAW, dx + half + 2, by, deckW - half - 4, 24, g_wnd,
                               reinterpret_cast<HMENU>(INT_PTR(3000 + d)), g_self, nullptr);
    g_deckCtl[d].push_back(learn);
  }

  g_midiStatus = CreateWindowW(L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_LEFT | SS_ENDELLIPSIS, kMargin, ch - kMargin - 18,
                               kDecks * deckW + (kDecks - 1) * kDeckGap, 18, g_wnd, nullptr, g_self, nullptr);
  SendMessageW(g_midiStatus, WM_SETFONT, reinterpret_cast<WPARAM>(g_font), TRUE);
  SetWindowTextW(g_midiStatus, LearnStatus().c_str());

  RegisterHotKey(g_wnd, kHotkeyId, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, 'S');
  SetTimer(g_wnd, 1, 250, nullptr);
  RefreshDeckCount();
  CreateStrips();
  // The floating panel is optional now that the faders live in the mixer.
  if (GetPrivateProfileIntW(L"Window", L"ShowPanel", 0, g_iniPath)) ShowWindow(g_wnd, SW_SHOWNOACTIVATE);

  MSG msg;
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }
  return 0;
}

bool IsRekordbox() {
  wchar_t path[MAX_PATH];
  GetModuleFileNameW(nullptr, path, MAX_PATH);
  const wchar_t* name = wcsrchr(path, L'\\');
  return name && _wcsicmp(name + 1, L"rekordbox.exe") == 0;
}

}  // namespace

// One line naming the values this build's table leaves kAbsent (the features
// that read them log their own "disabled" line or simply publish nothing).
void LogAbsentValues() {
  char names[2048] = {};
  int n = 0;
#define RB_ABSENT_U32(name)                                                                       \
  if (R->name == kAbsent) {                                                                       \
    ++n;                                                                                          \
    if (strlen(names) + sizeof(#name) + 2 < sizeof(names)) strcat_s(names, n > 1 ? ", " #name : #name); \
  }
#define RB_ABSENT_I32(name)
#define RB_ABSENT_BYTES(name)
#define RB_ABSENT_STR(name)
#define RB_ABSENT(kind, space, name) RB_ABSENT_##kind(name)
  RB_FIELDS(RB_ABSENT)
#undef RB_ABSENT
#undef RB_ABSENT_U32
#undef RB_ABSENT_I32
#undef RB_ABSENT_BYTES
#undef RB_ABSENT_STR
  if (n) Log("table %s: %d values not ported (features using them stay off): %s", R->versionName, n, names);
}

// Picks the offset table of the running build from its PE header (no file IO
// and no version API: this DLL is the version.dll proxy and DllMain holds the
// loader lock). [Debug] ForceTable=<version> uses that table on any build; the
// byte checks still guard every patch site.
bool SelectTable() {
  auto dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(g_base);
  auto nt = reinterpret_cast<const IMAGE_NT_HEADERS64*>(g_base + dos->e_lfanew);
  const uint32_t stamp = nt->FileHeader.TimeDateStamp, size = nt->OptionalHeader.SizeOfImage;
  wchar_t force[32] = {};
  GetPrivateProfileStringW(L"Debug", L"ForceTable", L"", force, 32, g_iniPath);
  for (const OffsetTable* t : kTables) {
    wchar_t name[32];
    swprintf(name, 32, L"%hs", t->versionName);
    if (force[0] ? wcscmp(force, name) == 0 : t->buildStamp == stamp && t->imageSize == size) {
      R = t;
      // first line of every session (tools/live.ps1 gate cuts the log here)
      Log("rekordbox build %s (stamp 0x%x, size 0x%x) -> table %s%s", t->buildStamp == stamp && t->imageSize == size ? t->versionName : "unknown",
          stamp, size, t->versionName, force[0] ? " (forced by [Debug] ForceTable)" : "");
      LogAbsentValues();
      return true;
    }
  }
  if (force[0])
    Log("[Debug] ForceTable=%ls names no table - StemMixer inactive", force);
  else
    Log("unknown rekordbox build stamp=0x%x size=0x%x - StemMixer inactive", stamp, size);
  return false;
}

BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_DETACH) {
    // Stop the writer before unmapping: a 5 ms tick landing in freed code after
    // FreeLibrary would crash rekordbox. Never TerminateThread - if it does not
    // report back in a second, leave the mapping mapped (leaked on purpose) so
    // it can never read unmapped memory.
    InterlockedExchange(&g_deckStateStop, 1);
    if (g_deckStateThread && WaitForSingleObject(g_deckStateThread, 1000) == WAIT_OBJECT_0) {
      CloseHandle(g_deckStateThread);
      g_deckStateThread = nullptr;
    }
    return TRUE;
  }
  if (reason != DLL_PROCESS_ATTACH) return TRUE;
  g_self = inst;
  DisableThreadLibraryCalls(inst);
  if (!IsRekordbox()) return TRUE;

  wchar_t dir[MAX_PATH];
  GetModuleFileNameW(inst, dir, MAX_PATH);
  *wcsrchr(dir, L'\\') = 0;
  swprintf(g_iniPath, MAX_PATH, L"%s\\StemMixer.ini", dir);
  wchar_t appdata[MAX_PATH];
  if (SUCCEEDED(SHGetFolderPathW(nullptr, CSIDL_LOCAL_APPDATA, nullptr, 0, appdata)))
    swprintf(g_logPath, MAX_PATH, L"%s\\StemMixer.log", appdata);
  else
    swprintf(g_logPath, MAX_PATH, L"%s\\StemMixer.log", dir);

  g_base = reinterpret_cast<uintptr_t>(GetModuleHandleW(nullptr));
  if (!SelectTable()) return TRUE;  // first: everything below reads R
  LoadIni();
  Log("StemMixer loaded, image base %p, parts V=%d I=%d B=%d D=%d", reinterpret_cast<void*>(g_base), g_partId[0], g_partId[1],
      g_partId[2], g_partId[3]);
  if (InstallHooks()) {
    Log("hooks installed");
    CloseHandle(CreateThread(nullptr, 0, UiThread, nullptr, 0, nullptr));
  }
  return TRUE;
}
