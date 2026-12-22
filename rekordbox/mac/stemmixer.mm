// StemMixer for rekordbox 7 on macOS (arm64).
//
// Loaded by rekordbox as a stand-in for its bundled libcld.0.dylib, which it
// re-exports (see build.sh), so rekordbox's own executable is not modified.
//
// Unlike the Windows build, nothing here uses fixed addresses: the macOS
// rekordbox binary keeps its symbol table, so every function, vtable and
// table is looked up by name when the library loads. If a name is missing
// (a rekordbox update renamed something), StemMixer logs it and stays inactive.
//
// Status: per-stem levels, floating panel, MIDI modifier + jog control,
// watch-folder import, in-mixer knobs. Not ported: STEM waveform scaling.

#import <Cocoa/Cocoa.h>
#import <CoreMIDI/CoreMIDI.h>
#include <dlfcn.h>
#include <Security/Security.h>
#include <libkern/OSCacheControl.h>
#include <objc/runtime.h>
#include <cxxabi.h>
#include <mach-o/dyld.h>
#include <mach-o/nlist.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <mach/mach_vm.h>
#include <sys/mman.h>
#include <fcntl.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <map>
#include <mutex>
#include <string>
#include <vector>
#include <sqlite3.h>  // types and constants only; the functions come from rekordbox's libsqlcipher
#include <sys/stat.h>
#include <dirent.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <cstddef>
#include "../src/deckstate.h"
#include <thread>

namespace {

constexpr int kDecks = 4;
constexpr int kStems = 4;
constexpr int kIsoSteps = 255;
constexpr int kIsoUnity = 128;  // ISOLATOR_GAIN_TABLE[128] = 1.0 (0 dB)

// IDjPlayerControl vtable slots (Itanium ABI: two destructor slots, so one more than MSVC).
constexpr int kSlotSetPartMute = 83;  // void (IDjPlayerControl*, PART, bool)
constexpr int kSlotSetPartIso = 84;   // void (IDjPlayerControl*, PART, double 0..1)
constexpr long kIfaceInDjPlayerUnit = 0x180;  // __ZThn384_: IDjPlayerControl base inside DjPlayerUnit
constexpr uint32_t kHolderInstance = 0x40;    // juce::SingletonHolder: CriticalSection, then the instance
constexpr uint32_t kEngineGraph = 0xc8;       // DjEngineIF -> RekordboxDjSystem (a DjUnitAudioGraph)
constexpr uint32_t kGraphPlayersData = 0x458, kGraphPlayersCount = 0x464;  // DjUnitAudioGraph::getPlayerControl
constexpr uint32_t kSenderInner = 0x40;       // DjPlayerStreamingEventSender -> wrapped IDjPlayerControl

const char* kStemNames[kStems] = {"VOCAL", "INST", "DRUMS", "BASS"};  // panel column order
int g_partId[kStems] = {1, 0, 2, 3};  // audiopart::PART {INST=0, VOCAL=1, DRUMS=2, BASS=3}
std::atomic<int> g_value[kDecks][kStems];
// Each stem is IN (pad lit) or OUT (pad dark); a pad tap flips it. Levels in between keep the
// state, so a tap finishes a jog fade: turning an IN stem down -> tap kills, turning an OUT
// stem up -> tap brings it to 0 dB. Zero-initialised = every stem IN.
std::atomic<bool> g_out[kDecks][kStems];

// Silence makes a stem OUT, 0 dB or above makes it IN. Called on every level change.
void TrackInOut(int deck, int stem) {
  int v = g_value[deck][stem];
  if (v == 0) g_out[deck][stem] = true;
  else if (v >= kIsoUnity) g_out[deck][stem] = false;
}

__unsafe_unretained NSWindow* g_panelWindow = nil;  // our panel; skipped by the component tree dump
// Set by StemMixerInit at load time.
char g_logPath[1024], g_iniPath[1024];
uintptr_t g_engineHolder = 0, g_senderVtbl = 0;
const float* g_gainTable = nullptr;

using SetPartIsoFn = void (*)(void* iface, int part, double value);
using SetPartMuteFn = void (*)(void* iface, int part, bool mute);
SetPartIsoFn g_origSetIso = nullptr;
SetPartMuteFn g_origSetMute = nullptr;
thread_local bool t_ourCall = false;

void Log(const char* fmt, ...) {
  char line[1024];
  time_t t = time(nullptr);
  struct tm tm;
  localtime_r(&t, &tm);
  int n = snprintf(line, sizeof(line), "%02d:%02d:%02d ", tm.tm_hour, tm.tm_min, tm.tm_sec);
  va_list ap;
  va_start(ap, fmt);
  n += vsnprintf(line + n, sizeof(line) - n - 1, fmt, ap);
  va_end(ap);
  if (n > int(sizeof(line)) - 2) n = sizeof(line) - 2;
  line[n++] = '\n';
  int fd = open(g_logPath, O_WRONLY | O_APPEND | O_CREAT, 0644);
  if (fd < 0) {  // tells why the normal log failed
    int err = errno;
    fd = open("/tmp/StemMixer.log", O_WRONLY | O_APPEND | O_CREAT, 0644);
    if (fd < 0) return;
    dprintf(fd, "[open %s failed: errno %d] ", g_logPath, err);
  }
  write(fd, line, n);
  close(fd);
}

// ---------------------------------------------------------------- memory access

template <class T>
bool SafeRead(uintptr_t p, T* out) {
  mach_vm_size_t got = 0;
  return p && mach_vm_read_overwrite(mach_task_self(), p, sizeof(T), reinterpret_cast<mach_vm_address_t>(out), &got) ==
                  KERN_SUCCESS && got == sizeof(T);
}

bool WritePointer(uintptr_t* slot, uintptr_t value) {
  uintptr_t page = reinterpret_cast<uintptr_t>(slot) & ~uintptr_t(vm_page_size - 1);
  if (mprotect(reinterpret_cast<void*>(page), vm_page_size, PROT_READ | PROT_WRITE) != 0 &&
      vm_protect(mach_task_self(), page, vm_page_size, false, VM_PROT_READ | VM_PROT_WRITE | VM_PROT_COPY) != KERN_SUCCESS)
    return false;
  *slot = value;
  mprotect(reinterpret_cast<void*>(page), vm_page_size, PROT_READ);
  return true;
}

// ---------------------------------------------------------------- symbols

// The rekordbox executable's image in this process.
bool RekordboxImage(const mach_header_64** hdr, intptr_t* slide) {
  for (uint32_t i = 0; i < _dyld_image_count(); ++i) {
    const char* base = strrchr(_dyld_get_image_name(i), '/');
    if (!base || strcmp(base, "/rekordbox") != 0) continue;
    *hdr = reinterpret_cast<const mach_header_64*>(_dyld_get_image_header(i));
    *slide = _dyld_get_image_vmaddr_slide(i);
    return true;
  }
  return false;
}

// Looks up (mangled, leading underscore) names in rekordbox's own symbol table.
bool ResolveSymbols(std::map<std::string, uintptr_t>* want) {
  const mach_header_64* hdr;
  intptr_t slide;
  if (RekordboxImage(&hdr, &slide)) {
    const symtab_command* symtab = nullptr;
    const segment_command_64* linkedit = nullptr;
    auto cmd = reinterpret_cast<const load_command*>(hdr + 1);
    for (uint32_t c = 0; c < hdr->ncmds; ++c) {
      if (cmd->cmd == LC_SYMTAB) symtab = reinterpret_cast<const symtab_command*>(cmd);
      if (cmd->cmd == LC_SEGMENT_64 && !strcmp(reinterpret_cast<const segment_command_64*>(cmd)->segname, SEG_LINKEDIT))
        linkedit = reinterpret_cast<const segment_command_64*>(cmd);
      cmd = reinterpret_cast<const load_command*>(reinterpret_cast<const char*>(cmd) + cmd->cmdsize);
    }
    if (!symtab || !linkedit) return false;
    uintptr_t le = slide + linkedit->vmaddr - linkedit->fileoff;
    auto syms = reinterpret_cast<const nlist_64*>(le + symtab->symoff);
    auto strs = reinterpret_cast<const char*>(le + symtab->stroff);
    size_t found = 0;
    for (uint32_t s = 0; s < symtab->nsyms && found < want->size(); ++s) {
      if ((syms[s].n_type & N_STAB) || (syms[s].n_type & N_TYPE) != N_SECT) continue;
      auto it = want->find(strs + syms[s].n_un.n_strx);
      if (it != want->end() && !it->second) {
        it->second = syms[s].n_value + slide;
        ++found;
      }
    }
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- players

void* Engine() {
  uintptr_t e = 0;
  SafeRead(g_engineHolder + kHolderInstance, &e);
  return reinterpret_cast<void*>(e);
}

// The deck players (IDjPlayerControl*, possibly streaming-event decorators), in deck order.
int Players(uintptr_t* out, int max) {
  uintptr_t graph = 0, data = 0;
  int n = 0;
  if (!SafeRead(reinterpret_cast<uintptr_t>(Engine()) + kEngineGraph, &graph) ||
      !SafeRead(graph + kGraphPlayersData, &data) || !SafeRead(graph + kGraphPlayersCount, &n) || !data || n <= 0 || n > 16)
    return 0;
  int k = 0;
  for (int i = 0; i < n && k < max; ++i) SafeRead(data + i * 8, &out[k++]);
  return k;
}

uintptr_t Inner(uintptr_t p) {
  uintptr_t vt = 0, inner = 0;
  if (SafeRead(p, &vt) && vt == g_senderVtbl && SafeRead(p + kSenderInner, &inner)) return inner;
  return p;
}

int DeckOfIface(void* iface) {
  uintptr_t players[16];
  int n = Players(players, 16);
  for (int i = 0; i < n; ++i)
    if (players[i] == uintptr_t(iface) || Inner(players[i]) == uintptr_t(iface)) return i;
  return -1;
}

std::atomic<int> g_sent[kDecks][kStems];  // level last passed to setPartIsoValue, -1 = none (StemMixerInit)

void ApplyStem(int deck, int stem) {
  TrackInOut(deck, stem);
  uintptr_t players[16], vt = 0, fn = 0;
  int n = Players(players, 16);
  if (deck >= n || !players[deck] || !SafeRead(players[deck], &vt) || !SafeRead(vt + kSlotSetPartIso * 8, &fn)) {
    Log("ApplyStem deck %d: %d players, player %p, no call", deck + 1, n, deck < n ? (void*)players[deck] : nullptr);
    return;
  }
  const int v = g_value[deck][stem];
  t_ourCall = true;
  reinterpret_cast<SetPartIsoFn>(fn)(reinterpret_cast<void*>(players[deck]), g_partId[stem], v / double(kIsoSteps));
  t_ourCall = false;
  g_sent[deck][stem] = v;  // logged by LogSent on a tap / jog release, never per jog tick (MIDI thread)
}

// What ApplyStem last sent rekordbox for this stem: tools/stem_check.py checks it
// against the published level, as macOS has no foreign-process reads of the
// part's live gain (Windows reads it with tools/mem.py).
void LogSent(int d, int s, const char* why) {
  int v = g_sent[d][s];
  if (v < 0) return Log("deck %d: %s no setPartIsoValue sent yet (%s)", d + 1, kStemNames[s], why);
  Log("deck %d: %s setPartIsoValue part %d value %.6f, gain table %.6f (%s)", d + 1, kStemNames[s], g_partId[s],
      v / double(kIsoSteps), double(g_gainTable[v]), why);
}

void ApplyDeck(int deck) {
  for (int s = 0; s < kStems; ++s) ApplyStem(deck, s);
}

// Safety net, as on Windows: re-sends every non-unity level about once a second.
void ReapplyLevels() {
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s)
      if (g_value[d][s] != kIsoUnity) ApplyStem(d, s);
}

void SyncUi(int deck);  // panel refresh (main thread)

void PostSync(int deck) {
  dispatch_async(dispatch_get_main_queue(), ^{ SyncUi(deck); });
}

void HookSetIso(void* iface, int part, double value) {
  g_origSetIso(iface, part, value);
  if (t_ourCall) return;
  int deck = DeckOfIface(iface);
  Log("rekordbox setPartIsoValue: deck %d part %d value %.3f", deck + 1, part, value);
  if (deck < 0 || deck >= kDecks) return;
  for (int s = 0; s < kStems; ++s)
    if (g_partId[s] == part) {
      g_value[deck][s] = int(std::lround(value * kIsoSteps));
      TrackInOut(deck, s);
    }
  PostSync(deck);
}

// Loading a track unmutes INST, VOCAL and DRUMS within a few ms; that resets the deck's levels.
double g_unmuteTime[kDecks][kStems];

void HookSetMute(void* iface, int part, bool mute) {
  g_origSetMute(iface, part, mute);
  int d = DeckOfIface(iface);
  Log("rekordbox setPartMute: deck %d part %d mute %d", d + 1, part, int(mute));
  if (d < 0 || d >= kDecks || part < 0 || part >= kStems || mute) return;
  double now = CFAbsoluteTimeGetCurrent();
  g_unmuteTime[d][part] = now;
  for (int p = 0; p < 3; ++p)
    if (now - g_unmuteTime[d][p] > 0.05) return;
  for (int p = 0; p < kStems; ++p) g_unmuteTime[d][p] = 0;
  for (int s = 0; s < kStems; ++s) g_value[d][s] = kIsoUnity;
  ApplyDeck(d);
  PostSync(d);
  Log("deck %d: track loaded, stem levels reset", d + 1);
}

// Replaces the IDjPlayerControl-in-DjPlayerUnit vtable entry that holds `thunk`.
// The vtable group is searched from its symbol; the entry must sit at `slot`
// of a sub-vtable whose offset-to-top is -0x180, or nothing is patched.
bool PatchThunk(uintptr_t vtable, uintptr_t thunk, int slot, void* hook, void** orig) {
  for (uintptr_t p = vtable; p < vtable + 0x4000; p += 8) {
    uintptr_t v = 0;
    if (!SafeRead(p, &v) || v != thunk) continue;
    long offsetToTop = 0;
    if (!SafeRead(p - slot * 8 - 16, &offsetToTop) || offsetToTop != -kIfaceInDjPlayerUnit) continue;
    *orig = reinterpret_cast<void*>(v);
    return WritePointer(reinterpret_cast<uintptr_t*>(p), reinterpret_cast<uintptr_t>(hook));
  }
  return false;
}

bool InstallHooks() {
  std::map<std::string, uintptr_t> s = {
      {"__ZN8djengine10DjEngineIF15singletonHolderE", 0},
      {"__ZTVN6rbxfrm12DjPlayerUnitE", 0},
      {"__ZTVN6rbxfrm28DjPlayerStreamingEventSenderE", 0},
      {"__ZN6rbxfrm28DjPlayerStreamingEventSender15setPartIsoValueENS_9audiopart4PARTEd", 0},
      {"__ZThn384_N6rbxfrm12DjPlayerUnit15setPartIsoValueENS_9audiopart4PARTEd", 0},
      {"__ZThn384_N6rbxfrm12DjPlayerUnit16setPartMuteStateENS_9audiopart4PARTEb", 0},
      {"__ZL19ISOLATOR_GAIN_TABLE", 0},
  };
  if (!ResolveSymbols(&s)) {
    Log("rekordbox symbol table not found - StemMixer disabled");
    return false;
  }
  for (auto& [name, addr] : s)
    if (!addr) {
      Log("symbol %s not found (rekordbox updated?) - StemMixer disabled", name.c_str());
      return false;
    }
  g_engineHolder = s["__ZN8djengine10DjEngineIF15singletonHolderE"];
  g_gainTable = reinterpret_cast<const float*>(s["__ZL19ISOLATOR_GAIN_TABLE"]);
  // The address point follows offset-to-top, typeinfo and any virtual-base offsets
  // (the sender has one, so it is +0x18); it is where slot 84 holds setPartIsoValue.
  uintptr_t senderVt = s["__ZTVN6rbxfrm28DjPlayerStreamingEventSenderE"];
  for (uintptr_t ap = senderVt + 16; ap <= senderVt + 64 && !g_senderVtbl; ap += 8) {
    uintptr_t fn = 0;
    if (SafeRead(ap + kSlotSetPartIso * 8, &fn) &&
        fn == s["__ZN6rbxfrm28DjPlayerStreamingEventSender15setPartIsoValueENS_9audiopart4PARTEd"])
      g_senderVtbl = ap;
  }
  if (!g_senderVtbl || g_gainTable[kIsoUnity] != 1.0f) {
    Log("vtable slot %d / gain table check failed - StemMixer disabled", kSlotSetPartIso);
    return false;
  }
  Log("sender vtable address point at +0x%lx", g_senderVtbl - senderVt);
  uintptr_t vt = s["__ZTVN6rbxfrm12DjPlayerUnitE"];
  if (!PatchThunk(vt, s["__ZThn384_N6rbxfrm12DjPlayerUnit15setPartIsoValueENS_9audiopart4PARTEd"], kSlotSetPartIso,
                  reinterpret_cast<void*>(&HookSetIso), reinterpret_cast<void**>(&g_origSetIso))) {
    Log("vtable hook (iso) failed - StemMixer disabled");
    return false;
  }
  if (!PatchThunk(vt, s["__ZThn384_N6rbxfrm12DjPlayerUnit16setPartMuteStateENS_9audiopart4PARTEb"], kSlotSetPartMute,
                  reinterpret_cast<void*>(&HookSetMute), reinterpret_cast<void**>(&g_origSetMute)))
    Log("vtable hook (mute) failed - knobs will not reset on track load");
  return true;
}

// ---------------------------------------------------------------- ini

// Minimal reader/writer for StemMixer.ini (same file as on Windows; ';' comments).
bool IniGet(const char* section, const char* key, std::string* out) {
  std::ifstream f(g_iniPath);
  std::string line, cur;
  while (std::getline(f, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.empty() || line[0] == ';') continue;
    if (line[0] == '[') {
      cur = line.substr(1, line.find(']') - 1);
      continue;
    }
    size_t eq = line.find('=');
    if (cur == section && eq != std::string::npos && line.compare(0, eq, key) == 0 && eq == strlen(key)) {
      *out = line.substr(eq + 1);
      return true;
    }
  }
  return false;
}

int IniInt(const char* section, const char* key, int def) {
  std::string v;
  return IniGet(section, key, &v) ? atoi(v.c_str()) : def;
}

// Sets key=value in [section] (value null: removes the key), keeping comments and order.
void IniSet(const char* section, const char* key, const char* value) {
  std::vector<std::string> lines;
  {
    std::ifstream f(g_iniPath);
    for (std::string l; std::getline(f, l);) lines.push_back(l);
  }
  std::string cur, k = std::string(key) + "=";
  int sectionEnd = -1;
  for (int i = 0; i < int(lines.size()); ++i) {
    const std::string& l = lines[i];
    if (!l.empty() && l[0] == '[') {
      cur = l.substr(1, l.find(']') - 1);
      if (cur == section) sectionEnd = i + 1;
      continue;
    }
    if (cur != section) continue;
    if (l.compare(0, k.size(), k) == 0) {
      if (value)
        lines[i] = k + value;
      else
        lines.erase(lines.begin() + i);
      sectionEnd = -2;
      break;
    }
    if (!l.empty() && l[0] != ';') sectionEnd = i + 1;
  }
  if (sectionEnd == -1 && value) {
    lines.push_back(std::string("[") + section + "]");
    lines.push_back(k + value);
  } else if (sectionEnd >= 0 && value) {
    lines.insert(lines.begin() + sectionEnd, k + value);
  }
  std::ofstream f(g_iniPath, std::ios::trunc);
  for (const std::string& l : lines) f << l << '\n';
}


// ---------------------------------------------------------------- MIDI
//
// Hold a modifier button and turn that deck's jog wheel to change a stem's level
// (as on Windows; [Midi] in StemMixer.ini). rekordbox reads controllers through
// JUCE -> CoreMIDI MIDIInputPortCreateWithProtocol; its import entries for that
// and MIDIPortConnectSource are redirected, and the configured controller's
// ports get a receive block that filters the messages before rekordbox's own.

struct MidiKey {
  uint8_t status = 0, data1 = 0;  // note on/off -> 0x9n, CC -> 0xBn
  bool operator==(const MidiKey& o) const { return status == o.status && data1 == o.data1; }
};

struct HeldMod {
  bool down = false, usedJog = false;
  uint32_t pressWord = 0;  // the held-back press (MIDI 1.0 UMP word)
};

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
int g_jogMsgs[kDecks][128], g_jogSum[kDecks][128];  // logged on release, for tuning JogSensitivity
int g_jogEncoding = 64;
int g_modifierTap = 1;  // tap: 0 = swallowed, 1 = reaches rekordbox, 2 = toggles the stem
std::string g_controller;      // "Controller.<name>" section of the handled controller, "" = none (g_midiMx)
std::string g_controllerPort;  // its MIDI source name (g_midiMx)
bool g_logMidiOut = false;  // [Midi] LogOut=1: log rekordbox's note messages to the controller
bool g_padLeds = true;      // [Midi] PadLeds=0: no pad LED feedback
bool g_midiReplay = false;  // [Midi] Replay=1: midi.sock feeds rekordbox (see MidiReplayThread)
bool g_logMidiIn = false;   // [Midi] LogIn=1: log replayed messages

// learn wizard: steps 0..kStems-1 = modifiers, kStems = jog
int g_learnDeck = -1, g_learnStep = 0;
double g_learnJogUntil = 0;
constexpr double kJogLearnSeconds = 1.5;

void UpdateLearnUi();  // panel (main thread)

void PostLearnUi() {
  dispatch_async(dispatch_get_main_queue(), ^{ UpdateLearnUi(); });
}

void LogJogStats(int d) {
  for (int c = 0; c < 128; ++c)
    if (g_jogMsgs[d][c]) Log("deck %d: jog data1 %02X sent %d messages, total delta %d", d + 1, c, g_jogMsgs[d][c], g_jogSum[d][c]);
  memset(g_jogMsgs[d], 0, sizeof(g_jogMsgs[d]));
  memset(g_jogSum[d], 0, sizeof(g_jogSum[d]));
}

int JogDelta(int v) {
  if (g_jogEncoding == 2) return v < 64 ? v : v - 128;
  return v - 64;
}

std::string KeyText(const MidiKey& k) {
  char b[8];
  snprintf(b, sizeof(b), "%02X %02X", k.status, k.data1);
  return b;
}

std::vector<MidiKey> ParseKeys(const char* text) {
  std::vector<MidiKey> out;
  unsigned a, b;
  int used;
  while (sscanf(text, " %x %x%n", &a, &b, &used) == 2) {
    out.push_back({uint8_t(a), uint8_t(b)});
    text += used;
  }
  return out;
}

void SaveDeckMidi(int d) {
  std::string sec;
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    sec = g_controller;
  }
  if (sec.empty()) return;  // learned without a controller section: nowhere to save
  char name[32];
  for (int s = 0; s < kStems; ++s) {
    snprintf(name, sizeof(name), "Deck%d.%s", d + 1, kStemNames[s]);
    IniSet(sec.c_str(), name, g_midi[d].hasMod[s] ? KeyText(g_midi[d].mod[s]).c_str() : nullptr);
  }
  std::string jog;
  for (const MidiKey& k : g_midi[d].jog) jog += (jog.empty() ? "" : " ") + KeyText(k);
  snprintf(name, sizeof(name), "Deck%d.Jog", d + 1);
  IniSet(sec.c_str(), name, jog.empty() ? nullptr : jog.c_str());
}

// The "Controller.<name>" section whose <name> is part of a MIDI endpoint name, or "".
std::string ControllerFor(const char* port) {
  std::ifstream f(g_iniPath);
  for (std::string l; std::getline(f, l);) {
    if (l.rfind("[Controller.", 0) != 0) continue;
    std::string sec = l.substr(1, l.find(']') - 1);
    if (sec.size() > 11 && strstr(port, sec.c_str() + 11)) return sec;
  }
  return "";
}

// Loads a controller's pad + jog mapping; it replaces the one in use.
void LoadController(const std::string& sec, const std::string& port) {
  char name[32];
  std::string v;
  DeckMidi decks[kDecks];
  for (int d = 0; d < kDecks; ++d) {
    for (int s = 0; s < kStems; ++s) {
      snprintf(name, sizeof(name), "Deck%d.%s", d + 1, kStemNames[s]);
      auto keys = ParseKeys(IniGet(sec.c_str(), name, &v) ? v.c_str() : "");
      decks[d].hasMod[s] = !keys.empty();
      if (!keys.empty()) decks[d].mod[s] = keys[0];
    }
    snprintf(name, sizeof(name), "Deck%d.Jog", d + 1);
    decks[d].jog = ParseKeys(IniGet(sec.c_str(), name, &v) ? v.c_str() : "");
  }
  double sens = std::clamp(IniGet(sec.c_str(), "JogSensitivity", &v) ? atof(v.c_str()) : 0.1, 0.01, 50.0);
  int enc = IniInt(sec.c_str(), "JogEncoding", 64);
  std::lock_guard<std::mutex> lk(g_midiMx);
  for (int d = 0; d < kDecks; ++d) g_midi[d] = decks[d];
  g_jogSens = sens;
  g_jogEncoding = enc;
  g_controller = sec;
  g_controllerPort = port;
}

// An ini from before [Controller.*] (install.sh keeps the old one): its [Midi] pad + jog
// mapping moves to [Controller.<Device>], else no controller would be handled.
void MigrateMidiIni() {
  std::string v, old;
  std::string sec = "Controller." + (IniGet("Midi", "Device", &v) && !v.empty() ? v : std::string("DDJ-FLX4"));
  std::vector<std::string> keys = {"JogSensitivity", "JogEncoding"};
  char name[32];
  for (int d = 0; d < kDecks; ++d) {
    for (int s = 0; s < kStems; ++s) snprintf(name, sizeof(name), "Deck%d.%s", d + 1, kStemNames[s]), keys.push_back(name);
    snprintf(name, sizeof(name), "Deck%d.Jog", d + 1), keys.push_back(name);
  }
  int moved = 0;
  for (const std::string& k : keys) {
    if (!IniGet("Midi", k.c_str(), &v)) continue;
    if (!IniGet(sec.c_str(), k.c_str(), &old)) IniSet(sec.c_str(), k.c_str(), v.c_str());  // a migrated section wins
    IniSet("Midi", k.c_str(), nullptr);
    ++moved;
  }
  if (IniGet("Midi", "Device", &v)) IniSet("Midi", "Device", nullptr);
  if (moved) Log("MIDI: moved %d old [Midi] mapping keys to [%s]", moved, sec.c_str());
}

void LoadMidiIni() {
  MigrateMidiIni();
  g_modifierTap = IniInt("Midi", "ModifierTap", 1);
  g_logMidiOut = IniInt("Midi", "LogOut", 0) != 0;
  g_padLeds = IniInt("Midi", "PadLeds", 1) != 0;
  g_midiReplay = IniInt("Midi", "Replay", 0) != 0;
  g_logMidiIn = IniInt("Midi", "LogIn", 0) != 0;
}

void StartLearn(int d) {
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    g_learnDeck = d;
    g_learnStep = 0;
    g_learnJogUntil = 0;
    g_midi[d] = DeckMidi{};
  }
  Log("MIDI learn started for deck %d", d + 1);
  UpdateLearnUi();
}

// Called from the panel timer: finishes the jog step once the wheel stopped.
void PollLearn() {
  int done = -1;
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    if (g_learnDeck >= 0 && g_learnStep == kStems && g_learnJogUntil && CFAbsoluteTimeGetCurrent() > g_learnJogUntil) {
      done = g_learnDeck;
      g_learnDeck = -1;
    }
  }
  if (done >= 0) {
    SaveDeckMidi(done);
    Log("MIDI learn finished for deck %d (%zu jog messages)", done + 1, g_midi[done].jog.size());
    UpdateLearnUi();
  }
}

std::string LearnStatus() {
  std::lock_guard<std::mutex> lk(g_midiMx);
  char b[160];
  if (g_learnDeck < 0) {
    int n = 0;
    for (const DeckMidi& m : g_midi) n += !m.jog.empty();
    snprintf(b, sizeof(b), "%s", !n                     ? "MIDI: press LEARN under a deck to set up pad + jog control."
                                 : g_modifierTap == 2 ? "MIDI: tap a learned pad = stem on/off; hold it + turn the jog = stem level."
                                                      : "MIDI: tap a learned pad = its rekordbox function; hold it + turn the jog = stem level.");
  } else if (g_learnStep < kStems) {
    snprintf(b, sizeof(b), "Deck %d: press the controller button for %s ...", g_learnDeck + 1, kStemNames[g_learnStep]);
  } else {
    snprintf(b, sizeof(b), "Deck %d: now turn the jog wheel ...", g_learnDeck + 1);
  }
  return b;
}

// Kills a stem, or brings a killed one back to 0 dB (panel stem name, knob right-click). Main thread.
void ToggleStem(int d, int s) {
  g_value[d][s] = g_value[d][s] == 0 ? kIsoUnity : 0;
  ApplyStem(d, s);
  SyncUi(d);
}

// A tap on the stem's MIDI modifier flips IN / OUT (see g_out): IN (lit) -> killed,
// OUT (dark) -> 0 dB. Main thread.
void PadTapStem(int d, int s) {
  g_value[d][s] = g_out[d][s] ? kIsoUnity : 0;
  ApplyStem(d, s);
  SyncUi(d);
  LogSent(d, s, g_value[d][s] ? "on by pad tap" : "killed by pad tap");
}

void SetStemValue(int d, int s, int v) {
  if (v == g_value[d][s]) return;
  g_value[d][s] = v;
  ApplyStem(d, s);
  PostSync(d);
}

// One MIDI 1.0 channel voice message (UMP word, message type 2). Returns true when it
// must not reach rekordbox; *replay is set to a held-back press to deliver first.
bool HandleMidi(uint32_t word, uint32_t* replay) {
  uint8_t st = (word >> 16) & 0xff, d1 = (word >> 8) & 0x7f, d2 = word & 0x7f;
  uint8_t type = st & 0xf0, ch = st & 0x0f;
  MidiKey key;
  bool pressed;
  if (type == 0x80 || type == 0x90) {
    key = {uint8_t(0x90 | ch), d1};
    pressed = type == 0x90 && d2 > 0;
  } else if (type == 0xb0) {
    key = {uint8_t(0xb0 | ch), d1};
    pressed = d2 > 0;
  } else {
    return false;
  }

  int adjDeck = -1, delta = 0;
  bool held[kStems] = {};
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
          PostLearnUi();
        }
      } else {
        bool isMod = false;
        for (int s = 0; s < kStems; ++s) isMod |= m.mod[s] == key;
        if (!isMod) {
          if (std::find(m.jog.begin(), m.jog.end(), key) == m.jog.end()) m.jog.push_back(key);
          g_learnJogUntil = CFAbsoluteTimeGetCurrent() + kJogLearnSeconds;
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
            hm = {true, false, word};
            g_jogRemainder[d][s] = 0;  // a new hold starts clean: no fraction left from the last fade
          }
          return true;
        }
        if (!hm.down) return g_modifierTap != 1;
        hm.down = false;
        LogJogStats(d);
        if (hm.usedJog) {  // once per release; the jog steps themselves log nothing
          char why[32];
          snprintf(why, sizeof(why), "level %d after jog", g_value[d][s].load());
          LogSent(d, s, why);
        }
        if (hm.usedJog || g_modifierTap == 0) return true;
        if (g_modifierTap == 2) {
          dispatch_async(dispatch_get_main_queue(), ^{ PadTapStem(d, s); });
          return true;
        }
        *replay = hm.pressWord;  // tap: rekordbox gets the press now, then this release
        return false;
      }
    for (int d = 0; d < kDecks && adjDeck < 0; ++d) {
      if (std::find(g_midi[d].jog.begin(), g_midi[d].jog.end(), key) == g_midi[d].jog.end()) continue;
      bool any = false;
      for (int s = 0; s < kStems; ++s) any |= held[s] = g_held[d][s].down;
      if (!any) return false;  // no modifier: normal jog
      for (int s = 0; s < kStems; ++s)
        if (held[s]) g_held[d][s].usedJog = true;
      adjDeck = d;
      delta = type == 0xb0 ? JogDelta(d2) : 0;  // touch notes are only swallowed
      ++g_jogMsgs[d][key.data1];
      g_jogSum[d][key.data1] += delta;
    }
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
      if (step) SetStemValue(adjDeck, s, std::clamp(g_value[adjDeck][s] + step, 0, kIsoSteps));
    }
  return true;
}

// Words per UMP message, by message type (top nibble of the first word).
constexpr int kUmpWords[16] = {1, 1, 1, 2, 2, 4, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4};

// Filters one event list; calls `next` with the original list when nothing changed.
void FilterEvents(const MIDIEventList* list, void* ref, MIDIReceiveBlock next) {
  size_t size = sizeof(MIDIEventList);
  const MIDIEventPacket* p = &list->packet[0];
  for (UInt32 i = 0; i < list->numPackets; ++i, p = MIDIEventPacketNext(p))
    size += sizeof(MIDIEventPacket) + p->wordCount * 4;
  size = size * 2 + 256;  // room for replayed presses
  std::vector<uint8_t> buf(size);
  auto out = reinterpret_cast<MIDIEventList*>(buf.data());
  MIDIEventPacket* cur = MIDIEventListInit(out, list->protocol);
  bool changed = false;
  p = &list->packet[0];
  for (UInt32 i = 0; i < list->numPackets && cur; ++i, p = MIDIEventPacketNext(p))
    for (UInt32 w = 0; w < p->wordCount && cur;) {
      int n = kUmpWords[p->words[w] >> 28];
      if (w + n > p->wordCount) break;
      uint32_t replay = 0;
      bool drop = (p->words[w] >> 28) == 2 && HandleMidi(p->words[w], &replay);
      if (replay) cur = MIDIEventListAdd(out, size, cur, p->timeStamp, 1, &replay);
      if (!drop && cur) cur = MIDIEventListAdd(out, size, cur, p->timeStamp, n, &p->words[w]);
      changed |= drop || replay;
      w += n;
    }
  if (!cur) {  // cannot happen with the size above; never lose messages
    next(list, ref);
    return;
  }
  if (!changed)
    next(list, ref);
  else if (out->numPackets)
    next(out, ref);
}

struct PortCtx {
  MIDIPortRef port = 0;
  MIDIProtocolID protocol;
  MIDIReceiveBlock block = nil;  // rekordbox's (JUCE's) own receive block
  std::atomic<bool> ours{false};
  std::atomic<void*> connRef{nullptr};  // MIDIPortConnectSource refcon of the controller, for replay
  std::string sec, name;  // its [Controller.*] section and source name, set before `ours`
};
std::mutex g_portMx;
std::vector<PortCtx*> g_ports;  // shortcut: never freed; rekordbox opens a few ports per session
// Serializes calls into rekordbox's block for the controller's port: the CoreMIDI
// thread and the replay socket (JUCE's UMP -> bytestream state is per port, unlocked).
std::mutex g_midiFwdMx;
std::atomic<PortCtx*> g_replayCtx{nullptr};  // the handled controller's port, once rekordbox connected it

std::string EndpointName(MIDIEndpointRef e) {
  CFStringRef cf = nullptr;
  char name[256] = "";
  if ((MIDIObjectGetStringProperty(e, kMIDIPropertyDisplayName, &cf) == noErr ||
       MIDIObjectGetStringProperty(e, kMIDIPropertyName, &cf) == noErr) && cf) {
    CFStringGetCString(cf, name, sizeof(name), kCFStringEncodingUTF8);
    CFRelease(cf);
  }
  return name;
}

// True while a MIDI source with exactly this name is plugged in.
bool SourcePresent(const std::string& name) {
  for (ItemCount i = 0, n = MIDIGetNumberOfSources(); i < n; ++i)
    if (EndpointName(MIDIGetSource(i)) == name) return true;
  return false;
}

// Makes ctx the handled controller, unless the one handled so far is still plugged
// in (only the first controller works; the same source reconnected is that one).
bool Activate(PortCtx* ctx) {
  std::string first;
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    first = g_controllerPort;
  }
  if (!first.empty() && first != ctx->name && SourcePresent(first)) return false;
  LoadController(ctx->sec, ctx->name);
  g_replayCtx = ctx;
  return true;
}

// A waiting controller sent something: it takes over once the first one is gone.
// Checked at most once a second (the source list is enumerated).
bool TryTakeOver(PortCtx* ctx) {
  static std::atomic<double> lastCheck{0};
  double now = CFAbsoluteTimeGetCurrent();
  if (now - lastCheck < 1.0) return false;
  lastCheck = now;
  if (!Activate(ctx)) return false;
  Log("MIDI: '%s' took over the stem control ([%s])", ctx->name.c_str(), ctx->sec.c_str());
  return true;
}

using PortCreateFn = OSStatus (*)(MIDIClientRef, CFStringRef, MIDIProtocolID, MIDIPortRef*, MIDIReceiveBlock);
using ConnectFn = OSStatus (*)(MIDIPortRef, MIDIEndpointRef, void*);
PortCreateFn g_origPortCreate = nullptr;
ConnectFn g_origConnect = nullptr;

OSStatus HookPortCreate(MIDIClientRef client, CFStringRef name, MIDIProtocolID protocol, MIDIPortRef* outPort,
                        MIDIReceiveBlock block) {
  auto ctx = new PortCtx;
  ctx->protocol = protocol;
  ctx->block = block;
  MIDIReceiveBlock wrapped = ^(const MIDIEventList* list, void* ref) {
    // a controller waiting behind the first one passes through untouched
    if (ctx->ours && (ctx == g_replayCtx || TryTakeOver(ctx))) {
      std::lock_guard<std::mutex> lk(g_midiFwdMx);
      FilterEvents(list, ref, block);
    } else {
      block(list, ref);
    }
  };
  OSStatus r = g_origPortCreate(client, name, protocol, outPort, wrapped);
  if (r == noErr && outPort) {
    ctx->port = *outPort;
    std::lock_guard<std::mutex> lk(g_portMx);
    g_ports.push_back(ctx);
  }
  return r;
}

OSStatus HookConnect(MIDIPortRef port, MIDIEndpointRef source, void* ref) {
  std::string name = EndpointName(source);
  PortCtx* ctx = nullptr;
  {
    std::lock_guard<std::mutex> lk(g_portMx);
    for (PortCtx* c : g_ports)
      if (c->port == port) ctx = c;
  }
  std::string sec = ControllerFor(name.c_str());
  bool ours = ctx && ctx->protocol == kMIDIProtocol_1_0 && !sec.empty();
  bool active = false;
  if (ours) {
    ctx->sec = sec, ctx->name = name;
    ctx->connRef = ref;
    ctx->ours = true;
    active = Activate(ctx);
  }
  Log("MIDI input '%s' connected%s%s", name.c_str(),
      !ours ? (ctx ? " (not handled)" : " (port not created through the hook)")
            : active ? " (pad + jog control active) as [" : " (waiting: another controller came first) as [",
      ours ? (sec + "]").c_str() : "");
  return g_origConnect(port, source, ref);
}

// Redirects rekordbox's import entry (__got) for a CoreMIDI function to `hook`.
bool PatchImport(const char* symbol, void* hook, void** orig) {
  void* real = dlsym(RTLD_DEFAULT, symbol);
  const mach_header_64* hdr;
  intptr_t slide;
  if (!real || !RekordboxImage(&hdr, &slide)) return false;
  int patched = 0;
  auto cmd = reinterpret_cast<const load_command*>(hdr + 1);
  for (uint32_t c = 0; c < hdr->ncmds; ++c, cmd = reinterpret_cast<const load_command*>(reinterpret_cast<const char*>(cmd) + cmd->cmdsize)) {
    if (cmd->cmd != LC_SEGMENT_64) continue;
    auto seg = reinterpret_cast<const segment_command_64*>(cmd);
    auto sect = reinterpret_cast<const section_64*>(seg + 1);
    for (uint32_t i = 0; i < seg->nsects; ++i, ++sect) {
      if (strcmp(sect->sectname, "__got") && strcmp(sect->sectname, "__auth_got") && strcmp(sect->sectname, "__la_symbol_ptr"))
        continue;
      auto slot = reinterpret_cast<uintptr_t*>(sect->addr + slide);
      for (uint64_t k = 0; k < sect->size / 8; ++k)
        if (slot[k] == uintptr_t(real) && WritePointer(&slot[k], uintptr_t(hook))) ++patched;
    }
  }
  if (patched) *orig = real;
  return patched > 0;
}

// ---- MIDI replay: [Midi] Replay=1 lets a local process (tools/memrec.py --replay,
// tools/stem_check.py) play controller messages into rekordbox as if the controller
// had sent them; same line protocol as Windows. One message per line, hex bytes:
// "B0 13 7F" goes straight to rekordbox's receive block, past HandleMidi; "C 97 10 7F"
// takes the controller's own path through HandleMidi first (stem pads, jog while a
// pad is held, taps; what StemMixer swallows never reaches rekordbox). Transport: a
// Unix socket in the support folder, mode 0600 (same user only), only while Replay=1.
// Nothing is replayed until rekordbox has connected the controller.
void ReplayOne(PortCtx* ctx, bool viaHandler, const unsigned b[3]) {
  // MIDI 1.0 channel voice message as a UMP word: type 2, group 0
  uint32_t word = 0x20000000u | (b[0] << 16) | (b[1] << 8) | b[2];
  alignas(8) uint8_t buf[sizeof(MIDIEventList) + 16];
  auto list = reinterpret_cast<MIDIEventList*>(buf);
  MIDIEventPacket* cur = MIDIEventListInit(list, kMIDIProtocol_1_0);
  if (!MIDIEventListAdd(list, sizeof(buf), cur, mach_absolute_time(), 1, &word)) return;
  if (g_logMidiIn) Log("MIDI replay%s: %02X %02X %02X", viaHandler ? " (controller path)" : "", b[0], b[1], b[2]);
  std::lock_guard<std::mutex> lk(g_midiFwdMx);  // same lock as the CoreMIDI thread path
  if (viaHandler)
    FilterEvents(list, ctx->connRef, ctx->block);
  else
    ctx->block(list, ctx->connRef);
}

void MidiReplayThread(std::string path) {
  sockaddr_un addr{};
  addr.sun_family = AF_UNIX;
  if (path.size() >= sizeof(addr.sun_path)) {
    Log("MIDI replay: socket path too long (%s), replay disabled", path.c_str());
    return;
  }
  strlcpy(addr.sun_path, path.c_str(), sizeof(addr.sun_path));
  // A socket file that still accepts connections belongs to another running
  // StemMixer: leave it alone. One that refuses is a stale leftover: remove it.
  int probe = socket(AF_UNIX, SOCK_STREAM, 0);
  bool live = probe >= 0 && connect(probe, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0;
  if (probe >= 0) close(probe);
  if (live) {
    Log("MIDI replay: another StemMixer serves %s - replay disabled here", path.c_str());
    return;
  }
  unlink(path.c_str());
  // No umask change (it is process-wide and rekordbox's threads run): connecting
  // needs write permission on the socket file, which the default umask gives only
  // its owner; chmod below narrows it to 0600.
  int srv = socket(AF_UNIX, SOCK_STREAM, 0);
  bool ok = srv >= 0 && bind(srv, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0;
  if (!ok || listen(srv, 1) != 0) {
    Log("MIDI replay: cannot listen on %s (errno %d), replay disabled", path.c_str(), errno);
    if (srv >= 0) close(srv);
    return;
  }
  chmod(path.c_str(), 0600);
  Log("MIDI replay: socket ready (%s)", path.c_str());
  for (;;) {
    int c = accept(srv, nullptr, nullptr);
    if (c < 0) {
      if (errno == EINTR) continue;
      Log("MIDI replay: accept failed (errno %d), replay disabled", errno);
      break;
    }
    std::string line;
    char buf[512];
    unsigned long sent = 0, dropped = 0;
    ssize_t got;
    while ((got = read(c, buf, sizeof(buf))) > 0)
      for (ssize_t i = 0; i < got; ++i) {
        if (buf[i] != '\n') {
          if (buf[i] != '\r' && line.size() < 64) line += buf[i];
          continue;
        }
        unsigned b[3] = {};
        const bool viaHandler = line.size() > 2 && (line[0] == 'C' || line[0] == 'c') && line[1] == ' ';
        int n = sscanf(line.c_str() + (viaHandler ? 2 : 0), "%x %x %x", &b[0], &b[1], &b[2]);
        line.clear();
        PortCtx* ctx = g_replayCtx;
        if (n < 2 || b[0] < 0x80 || b[0] > 0xef || b[1] > 0x7f || b[2] > 0x7f || !ctx) {
          ++dropped;
          continue;
        }
        ReplayOne(ctx, viaHandler, b);
        ++sent;
      }
    close(c);
    Log("MIDI replay: client done, %lu message(s) sent, %lu dropped%s", sent, dropped,
        g_replayCtx ? "" : " (controller input not connected)");
  }
  close(srv);
}

void StartMidiReplay() {
  if (!g_midiReplay) return;
  std::string path = g_iniPath;
  path = path.substr(0, path.rfind('/') + 1) + "midi.sock";
  std::thread(MidiReplayThread, path).detach();
}

// ---- pad LEDs: a stem modifier pad is lit while its stem is IN (see g_out)
//
// DDJ-FLX4 pad lights are on/off only: rekordbox itself sends just 7F (lit) and
// 00 (off) on the pad's own note (DDJ-FLX4.midi.csv: PAD FX1 pad 1 in and out =
// 9010 on deck channel 7, i.e. 97 10; XDJ-RX3.midi.csv likewise lists each pad's
// output on its input note). rekordbox sends to the controller with MIDISend and
// MIDISendEventList (both imported); their import entries are redirected so
// StemMixer learns rekordbox's (port, destination) for the configured controller
// and drops rekordbox's own LED messages for the learned modifier pads, so the two
// do not overwrite each other. StemMixer sends its values through the same port.

using SendFn = OSStatus (*)(MIDIPortRef, MIDIEndpointRef, const MIDIPacketList*);
using SendEventListFn = OSStatus (*)(MIDIPortRef, MIDIEndpointRef, const MIDIEventList*);
SendFn g_origSend = nullptr;
SendEventListFn g_origSendEventList = nullptr;
std::atomic<MIDIPortRef> g_ledPort{0};  // rekordbox's output port and destination for the controller
std::atomic<MIDIEndpointRef> g_ledDest{0};
std::atomic<bool> g_ledEventList{false};  // rekordbox talks to it with MIDISendEventList (else MIDISend)
std::mutex g_destMx;
std::map<MIDIEndpointRef, std::string> g_destSec;  // destination -> its [Controller.*] section, "" = none

// True (and remembers port + destination) when `dest` belongs to the handled controller.
// shortcut: two units of the same model share a section, both outputs count; match names if that matters.
bool OurDest(MIDIPortRef port, MIDIEndpointRef dest, bool eventList) {
  std::string sec;
  {
    std::lock_guard<std::mutex> lk(g_destMx);
    auto it = g_destSec.find(dest);
    if (it != g_destSec.end()) {
      sec = it->second;
    } else {
      std::string name = EndpointName(dest);
      sec = g_destSec[dest] = ControllerFor(name.c_str());
      Log("MIDI output '%s' (%s)%s", name.c_str(), eventList ? "MIDISendEventList" : "MIDISend",
          sec.empty() ? " (not handled)" : " (pad LEDs while its controller is handled)");
    }
  }
  bool ours;
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    ours = !sec.empty() && sec == g_controller;
  }
  if (ours) {
    g_ledPort = port;
    g_ledDest = dest;
    g_ledEventList = eventList;
  }
  return ours;
}

bool IsLedKey(uint8_t status, uint8_t data1) {
  if (!g_padLeds) return false;
  std::lock_guard<std::mutex> lk(g_midiMx);
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s)
      if (g_midi[d].hasMod[s] && (g_midi[d].mod[s].status & 0xf0) == 0x90 &&
          (g_midi[d].mod[s].status & 0x0f) == (status & 0x0f) && g_midi[d].mod[s].data1 == data1)
        return true;
  return false;
}

// One outgoing channel message to the controller: logs notes, returns true to drop it.
bool DropOutgoing(uint8_t status, uint8_t data1, uint8_t data2) {
  if ((status & 0xe0) != 0x80) return false;  // note on/off only: meters would flood the log
  if (g_logMidiOut) Log("MIDI out: %02X %02X %02X", status, data1, data2);
  return IsLedKey(status, data1);
}

// Bytes in a channel message by status high nibble; 0 = not a channel message.
int ChannelMsgLen(uint8_t status) {
  switch (status & 0xf0) {
    case 0x80: case 0x90: case 0xa0: case 0xb0: case 0xe0: return 3;
    case 0xc0: case 0xd0: return 2;
  }
  return 0;
}

OSStatus HookSend(MIDIPortRef port, MIDIEndpointRef dest, const MIDIPacketList* list) {
  if (!list || !OurDest(port, dest, false)) return g_origSend(port, dest, list);
  // rebuild the list without our pad LED notes; packets with anything but plain
  // channel messages (sysex, running status) pass unchanged
  size_t size = sizeof(MIDIPacketList);
  const MIDIPacket* p = &list->packet[0];
  for (UInt32 i = 0; i < list->numPackets; ++i, p = MIDIPacketNext(p)) size += sizeof(MIDIPacket) + p->length;
  std::vector<uint8_t> buf(size);
  auto out = reinterpret_cast<MIDIPacketList*>(buf.data());
  MIDIPacket* cur = MIDIPacketListInit(out);
  bool changed = false;
  p = &list->packet[0];
  for (UInt32 i = 0; i < list->numPackets && cur; ++i, p = MIDIPacketNext(p)) {
    bool plain = true;
    for (UInt16 k = 0; k < p->length && plain;) {
      int n = ChannelMsgLen(p->data[k]);
      plain = n && k + n <= p->length;
      k += n ? n : 1;
    }
    if (!plain) {
      cur = MIDIPacketListAdd(out, size, cur, p->timeStamp, p->length, p->data);
      continue;
    }
    for (UInt16 k = 0; k < p->length && cur;) {
      int n = ChannelMsgLen(p->data[k]);
      if (DropOutgoing(p->data[k], p->data[k + 1], n == 3 ? p->data[k + 2] : 0))
        changed = true;
      else
        cur = MIDIPacketListAdd(out, size, cur, p->timeStamp, n, &p->data[k]);
      k += n;
    }
  }
  if (!cur || !changed) return g_origSend(port, dest, list);  // !cur cannot happen; never lose messages
  return out->numPackets ? g_origSend(port, dest, out) : noErr;
}

OSStatus HookSendEventList(MIDIPortRef port, MIDIEndpointRef dest, const MIDIEventList* list) {
  if (!list || !OurDest(port, dest, true)) return g_origSendEventList(port, dest, list);
  size_t size = sizeof(MIDIEventList);
  const MIDIEventPacket* p = &list->packet[0];
  for (UInt32 i = 0; i < list->numPackets; ++i, p = MIDIEventPacketNext(p))
    size += sizeof(MIDIEventPacket) + p->wordCount * 4;
  std::vector<uint8_t> buf(size);
  auto out = reinterpret_cast<MIDIEventList*>(buf.data());
  MIDIEventPacket* cur = MIDIEventListInit(out, list->protocol);
  bool changed = false;
  p = &list->packet[0];
  for (UInt32 i = 0; i < list->numPackets && cur; ++i, p = MIDIEventPacketNext(p))
    for (UInt32 w = 0; w < p->wordCount && cur;) {
      uint32_t word = p->words[w];
      int n = kUmpWords[word >> 28];
      if (w + n > p->wordCount) break;
      if ((word >> 28) == 2 && DropOutgoing((word >> 16) & 0xff, (word >> 8) & 0x7f, word & 0x7f))
        changed = true;
      else
        cur = MIDIEventListAdd(out, size, cur, p->timeStamp, n, &p->words[w]);
      w += n;
    }
  if (!cur || !changed) return g_origSendEventList(port, dest, list);
  return out->numPackets ? g_origSendEventList(port, dest, out) : noErr;
}

// Sends one pad LED message through rekordbox's port, with the API rekordbox uses for it.
void SendLed(MIDIPortRef port, MIDIEndpointRef dest, uint8_t status, uint8_t data1, uint8_t value) {
  if (g_ledEventList && g_origSendEventList) {
    MIDIEventList list;
    uint32_t word = (0x2u << 28) | (uint32_t(status) << 16) | (uint32_t(data1) << 8) | value;  // MIDI 1.0 voice, group 0
    MIDIEventPacket* cur = MIDIEventListInit(&list, kMIDIProtocol_1_0);
    if (MIDIEventListAdd(&list, sizeof(list), cur, 0, 1, &word)) g_origSendEventList(port, dest, &list);
  } else if (g_origSend) {
    MIDIPacketList list;
    const Byte msg[3] = {status, data1, value};
    MIDIPacket* cur = MIDIPacketListInit(&list);
    if (MIDIPacketListAdd(&list, sizeof(list), cur, 0, 3, msg)) g_origSend(port, dest, &list);
  }
}

bool FourStems();

// Called every 50 ms on the main thread: sends changed pad LEDs, and all of them
// once a second in case a pad-mode switch or rekordbox reset the controller's lights.
void UpdatePadLeds() {
  static unsigned tick;
  static int sent[kDecks][kStems] = {{-1, -1, -1, -1}, {-1, -1, -1, -1}, {-1, -1, -1, -1}, {-1, -1, -1, -1}};
  MIDIPortRef port = g_ledPort;
  MIDIEndpointRef dest = g_ledDest;
  if (!g_padLeds || !port || !dest) return;
  bool all = ++tick % 20 == 0;
  bool four = FourStems();
  MidiKey keys[kDecks][kStems];
  bool has[kDecks][kStems];
  {
    std::lock_guard<std::mutex> lk(g_midiMx);
    for (int d = 0; d < kDecks; ++d)
      for (int s = 0; s < kStems; ++s) keys[d][s] = g_midi[d].mod[s], has[d][s] = g_midi[d].hasMod[s];
  }
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s) {
      if (!has[d][s] || (keys[d][s].status & 0xf0) != 0x90) continue;
      bool exists = four || s != 3;  // kStemNames[3] = BASS: none in 3-stem mode
      int v = exists && !g_out[d][s] ? 0x7f : 0;  // lit while IN
      if (!all && v == sent[d][s]) continue;
      SendLed(port, dest, keys[d][s].status, keys[d][s].data1, uint8_t(v));
      sent[d][s] = v;
    }
}

bool InstallMidiHook() {
  if (!PatchImport("MIDIInputPortCreateWithProtocol", reinterpret_cast<void*>(&HookPortCreate),
                   reinterpret_cast<void**>(&g_origPortCreate)) ||
      !PatchImport("MIDIPortConnectSource", reinterpret_cast<void*>(&HookConnect), reinterpret_cast<void**>(&g_origConnect)))
    return false;
  // output side (pad LEDs) is optional: input control works without it
  bool send = PatchImport("MIDISend", reinterpret_cast<void*>(&HookSend), reinterpret_cast<void**>(&g_origSend));
  bool list = PatchImport("MIDISendEventList", reinterpret_cast<void*>(&HookSendEventList),
                          reinterpret_cast<void**>(&g_origSendEventList));
  Log("MIDI output hooks: MIDISend %s, MIDISendEventList %s", send ? "ok" : "not patched", list ? "ok" : "not patched");
  return true;
}


// ---------------------------------------------------------------- watch folders
//
// New audio files in [Import] WatchFolderN are added to the collection the way
// File > Import > Import Folder adds them: db::DatabaseIF::importFile(paths,
// playlistId, false, false) on the message thread (rekordbox skips tracks it
// already has and runs its usual analysis). The playlist is looked up by name
// in master.db through rekordbox's own SQLCipher library, read-only.

using StringCtorFn = void (*)(void* self, const char* utf8);  // juce::String(CharPointer_UTF8)
using StringDtorFn = void (*)(void* self);
using HolderGetFn = void* (*)(void* holder);                    // juce::SingletonHolder<DatabaseIF>::get
using ImportFileFn = int (*)(void* db, const void* stringArray, unsigned playlist, bool, bool);
using SettingsFn = void* (*)();
using ProtectedFn = bool (*)(void* settings);
// db::DatabaseIF::addTrackToList(_list_type, Array<unsigned> const& contentIds, playlistId, _browse_type, long):
// what rekordbox's own "add to playlist" runs; unlike importFile's playlist argument it also tells
// the playlist tree, so the track count there updates. Returns -1 on failure. In
// db::DatabaseMediator::addTrackToList (DatabaseIF's forwards to it):
//   +0x20: ldr w8, [x2, #0xc]   (juce::Array numUsed: nothing to add returns)
//   +0x2c: mov x22, x1   +0x64: mov x20, x3   +0x60: mov x23, x4   (list type, playlist id, browse type)
//   +0x7c: cmp w23, #0x1   +0x94: cmp w22, #0x2   (browse type 1 = this collection, list type 2 = playlist)
//   +0xc0: mov w1, #0x2   (then the main db controller's add-to-playlist, vtable +0x358)
// The last argument is a device id, read only for browse type 2 (a device): 0 here.
using AddTrackToListFn = long (*)(void* db, int listType, const void* ids, unsigned playlist, int browseType, long device);
constexpr int kListPlaylist = 2, kBrowseLocal = 1;

struct ImportApi {
  StringCtorFn stringCtor;
  StringDtorFn stringDtor;
  HolderGetFn dbGet;
  uintptr_t dbHolder;
  ImportFileFn importFile;
  SettingsFn settings;
  ProtectedFn isProtected;
  AddTrackToListFn addTrackToList;  // optional: null = import straight into the playlist
} g_imp;

std::vector<std::string> g_watchDirs;
std::string g_importPlaylist;
int g_watchIntervalSec = 5;

// Quiet imports (see "quiet imports" below): import windows that open before this time go out
// of sight. Main thread only.
constexpr double kQuietTailSec = 3;  // windows that open right after the call returns
constexpr double kQuietMaxSec = 8;   // longer than the import takes
bool g_quietImports = false;
CFAbsoluteTime g_quietUntil = 0;

bool ResolveImportApi() {
  std::map<std::string, uintptr_t> s = {
      {"__ZN4juce6StringC1ENS_16CharPointer_UTF8E", 0},
      {"__ZN4juce6StringD1Ev", 0},
      {"__ZN4juce15SingletonHolderIN2db10DatabaseIFENS_15CriticalSectionELb0EE3getEv", 0},
      {"__ZN2db10DatabaseIF15singletonHolderE", 0},
      {"__ZN2db10DatabaseIF10importFileERKN4juce11StringArrayEjbb", 0},
      {"__ZN6djplay9SettingIF11getInstanceEv", 0},
      {"__ZNK6djplay9SettingIF18isLibraryProtectedEv", 0},
  };
  if (!ResolveSymbols(&s)) return false;
  for (auto& [name, addr] : s)
    if (!addr) {
      Log("symbol %s not found - watch folders disabled", name.c_str());
      return false;
    }
  g_imp.stringCtor = reinterpret_cast<StringCtorFn>(s["__ZN4juce6StringC1ENS_16CharPointer_UTF8E"]);
  g_imp.stringDtor = reinterpret_cast<StringDtorFn>(s["__ZN4juce6StringD1Ev"]);
  g_imp.dbGet = reinterpret_cast<HolderGetFn>(s["__ZN4juce15SingletonHolderIN2db10DatabaseIFENS_15CriticalSectionELb0EE3getEv"]);
  g_imp.dbHolder = s["__ZN2db10DatabaseIF15singletonHolderE"];
  g_imp.importFile = reinterpret_cast<ImportFileFn>(s["__ZN2db10DatabaseIF10importFileERKN4juce11StringArrayEjbb"]);
  g_imp.settings = reinterpret_cast<SettingsFn>(s["__ZN6djplay9SettingIF11getInstanceEv"]);
  g_imp.isProtected = reinterpret_cast<ProtectedFn>(s["__ZNK6djplay9SettingIF18isLibraryProtectedEv"]);
  const char* add = "__ZN2db10DatabaseIF14addTrackToListENS_10_list_typeERKN4juce5ArrayIjNS2_20DummyCriticalSectionELi0EEEjNS_12_browse_typeEl";
  std::map<std::string, uintptr_t> opt = {{add, 0}};
  if (ResolveSymbols(&opt) && opt[add]) g_imp.addTrackToList = reinterpret_cast<AddTrackToListFn>(opt[add]);
  else Log("symbol %s not found - playlist counts in rekordbox's tree may lag after imports", add);
  return true;
}

// First column of the first row of `sql` (text parameters `binds`) on master.db,
// read-only through rekordbox's own SQLCipher library; 0 when there is no row.
long long QueryMasterDb(const char* sql, const std::vector<std::string>& binds) {
  void* lib = dlopen("@executable_path/libsqlcipher.0.dylib", RTLD_NOLOAD | RTLD_LAZY);
  if (!lib) {
    Log("master.db: rekordbox's SQLCipher library is not loaded");
    return 0;
  }
#define SQL_FN(f) auto f##_ = reinterpret_cast<decltype(&f)>(dlsym(lib, #f))
  SQL_FN(sqlite3_open_v2);
  SQL_FN(sqlite3_exec);
  SQL_FN(sqlite3_busy_timeout);
  SQL_FN(sqlite3_prepare_v2);
  SQL_FN(sqlite3_bind_text);
  SQL_FN(sqlite3_step);
  SQL_FN(sqlite3_column_int64);
  SQL_FN(sqlite3_finalize);
  SQL_FN(sqlite3_close);
  SQL_FN(sqlite3_errmsg);
#undef SQL_FN
  if (!sqlite3_open_v2_ || !sqlite3_exec_ || !sqlite3_busy_timeout_ || !sqlite3_prepare_v2_ || !sqlite3_bind_text_ ||
      !sqlite3_step_ || !sqlite3_column_int64_ || !sqlite3_finalize_ || !sqlite3_close_ || !sqlite3_errmsg_)
    return 0;
  std::string path = std::string(NSHomeDirectory().UTF8String) + "/Library/Pioneer/rekordbox/master.db";
  sqlite3* db = nullptr;
  long long value = 0;
  if (sqlite3_open_v2_(path.c_str(), &db, SQLITE_OPEN_READONLY, nullptr) == SQLITE_OK) {
    sqlite3_busy_timeout_(db, 3000);
    // rekordbox 6/7 master.db passphrase (public, e.g. pyrekordbox)
    sqlite3_exec_(db, "PRAGMA key = '402fd482c38817c35ffa8ffb8c7d93143b749e7d315df7a81732a1ff43608497'", nullptr, nullptr,
                  nullptr);
    sqlite3_stmt* st = nullptr;
    if (sqlite3_prepare_v2_(db, sql, -1, &st, nullptr) == SQLITE_OK) {
      for (size_t i = 0; i < binds.size(); ++i) sqlite3_bind_text_(st, int(i + 1), binds[i].c_str(), -1, SQLITE_TRANSIENT);
      if (sqlite3_step_(st) == SQLITE_ROW) value = sqlite3_column_int64_(st, 0);
      sqlite3_finalize_(st);
    } else {
      Log("master.db query failed: %s", sqlite3_errmsg_(db));
    }
  }
  if (db) sqlite3_close_(db);
  return value;
}

// ID of the first normal (not folder, not intelligent) playlist called `name`, or 0.
unsigned PlaylistIdByName(const std::string& name) {
  long long id = QueryMasterDb(
      "select ID from djmdPlaylist where rb_local_deleted = 0 and Attribute = 0 and Name = ? order by Seq", {name});
  return id > 0 && id <= UINT32_MAX ? unsigned(id) : 0;
}

// Message thread. Returns false when rekordbox refused (Library Protection on);
// the watcher then retries on its next poll.
bool ImportFiles(const std::vector<std::string>& paths, unsigned playlist, int* result = nullptr) {
  void* settings = g_imp.settings();
  if (settings && g_imp.isProtected(settings)) {
    Log("watch folder: %zu new file(s) waiting - Library Protection is on", paths.size());
    return false;
  }
  void* db = g_imp.dbGet(reinterpret_cast<void*>(g_imp.dbHolder));
  if (!db) return false;
  std::vector<void*> strings(paths.size(), nullptr);  // juce::String is one pointer
  for (size_t i = 0; i < paths.size(); ++i) g_imp.stringCtor(&strings[i], paths[i].c_str());
  struct {
    void** data;
    int allocated, used;
  } array{strings.data(), int(strings.size()), int(strings.size())};  // juce::StringArray
  // With a playlist: into the collection first, then into the playlist through rekordbox's own
  // add (addTrackToList), which also updates the playlist tree's count; importFile's playlist
  // argument fills the playlist but leaves the count at its old value.
  bool viaAdd = playlist && g_imp.addTrackToList;
  if (g_quietImports) g_quietUntil = CFAbsoluteTimeGetCurrent() + kQuietMaxSec;
  int r = g_imp.importFile(db, &array, viaAdd ? 0 : playlist, false, false);
  if (viaAdd) {
    std::vector<unsigned> ids;  // new to the playlist only: a second add opens the "duplicates" dialog
    bool allFound = true;
    for (const std::string& p : paths) {
      long long id = QueryMasterDb(
          "select ID from djmdContent where rb_local_deleted = 0 and FolderPath = ? collate nocase", {p});
      if (id <= 0 || id > UINT32_MAX) {
        allFound = false;
        break;
      }
      if (!QueryMasterDb("select count(ID) from djmdSongPlaylist where rb_local_deleted = 0 and PlaylistID = ? and "
                         "ContentID = ?",
                         {std::to_string(playlist), std::to_string(id)}))
        ids.push_back(unsigned(id));
    }
    if (!allFound) {
      Log("watch folder: a new track is not in master.db yet - importing into the playlist directly");
      r = g_imp.importFile(db, &array, playlist, false, false);
    } else if (!ids.empty()) {
      struct {
        unsigned* data;
        int allocated, used;
      } list{ids.data(), int(ids.size()), int(ids.size())};  // juce::Array<unsigned>
      long added = g_imp.addTrackToList(db, kListPlaylist, &list, playlist, kBrowseLocal, 0);
      Log("watch folder: added %zu track(s) to playlist %u, rekordbox returned %ld", ids.size(), playlist, added);
    }
  }
  if (g_quietImports) g_quietUntil = CFAbsoluteTimeGetCurrent() + kQuietTailSec;
  if (result) *result = r;
  for (void*& str : strings) g_imp.stringDtor(&str);
  Log("watch folder: imported %zu file(s) into %s %u, rekordbox returned %d", paths.size(),
      playlist ? "playlist" : "collection", playlist, r);
  for (const std::string& p : paths) Log("  %s", p.c_str());
  return true;
}

bool IsAudioFile(const char* name) {
  const char* dot = strrchr(name, '.');
  if (!dot) return false;
  static const char* kExt[] = {".mp3", ".m4a", ".aac", ".mp4", ".wav", ".aif", ".aiff", ".flac", ".alac", ".ogg"};
  for (const char* e : kExt)
    if (strcasecmp(dot, e) == 0) return true;
  return false;
}

struct SeenFile {
  off_t size = 0;
  uint64_t stamp = 0;  // newest of creation / modification time, ns (copies keep the modification time)
  int stablePolls = 0;
  bool imported = false;
  bool appeared = false;  // showed up while rekordbox was running (a moved file keeps old time stamps)
};

uint64_t Ns(const timespec& t) { return uint64_t(t.tv_sec) * 1000000000ull + uint64_t(t.tv_nsec); }

void ScanFolder(const std::string& dir, std::map<std::string, SeenFile>* out, int depth) {
  if (depth > 16) return;
  DIR* d = opendir(dir.c_str());
  if (!d) return;
  while (dirent* e = readdir(d)) {
    if (e->d_name[0] == '.') continue;  // ., .., hidden files, ._ resource forks
    std::string path = dir + "/" + e->d_name;
    struct stat st;
    if (lstat(path.c_str(), &st) != 0) continue;
    if (S_ISDIR(st.st_mode)) {
      ScanFolder(path, out, depth + 1);
      continue;
    }
    if (!S_ISREG(st.st_mode) || !IsAudioFile(e->d_name)) continue;
    SeenFile f;
    f.size = st.st_size;
    f.stamp = std::max(Ns(st.st_birthtimespec), Ns(st.st_mtimespec));
    (*out)[path] = f;
  }
  closedir(d);
}

void WatchThread() {
  // Files newer than the last import are new; on the very first run everything
  // in the folders counts as new (rekordbox skips tracks it already has).
  std::string v;
  uint64_t last = IniGet("Import", "LastImport", &v) ? strtoull(v.c_str(), nullptr, 10) : 0;
  std::map<std::string, SeenFile> known;
  bool first = true;
  for (;; first = false, sleep(g_watchIntervalSec)) {
    std::map<std::string, SeenFile> now;
    for (const std::string& d : g_watchDirs) ScanFolder(d, &now, 0);
    std::vector<std::string> ready;
    uint64_t newest = last;
    for (auto& [path, f] : now) {
      auto it = known.find(path);
      if (it != known.end()) {
        f.imported = it->second.imported;
        f.appeared = it->second.appeared;
        // shortcut: "complete" = size and time unchanged for one poll (macOS has no
        // share-mode check like Windows); a copy that stalls longer than that is taken early.
        f.stablePolls = it->second.size == f.size && it->second.stamp == f.stamp ? it->second.stablePolls + 1 : 0;
      } else {
        f.appeared = !first;
      }
      if (f.imported || (f.stamp <= last && !f.appeared)) continue;
      if (f.stablePolls < 1 || f.size == 0) continue;
      ready.push_back(path);
      newest = std::max(newest, f.stamp);
    }
    if (!ready.empty()) {
      unsigned playlist = 0;  // 0 = collection only
      if (!g_importPlaylist.empty()) {
        playlist = PlaylistIdByName(g_importPlaylist);
        if (!playlist)
          Log("watch folder: playlist '%s' not found - importing into the collection only", g_importPlaylist.c_str());
      }
      __block bool ok = false;
      dispatch_semaphore_t done = dispatch_semaphore_create(0);
      std::vector<std::string> paths = ready;
      dispatch_async(dispatch_get_main_queue(), ^{
        ok = ImportFiles(paths, playlist);
        dispatch_semaphore_signal(done);
      });
      if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 120 * NSEC_PER_SEC)) != 0) {
        Log("watch folder: rekordbox did not take the import within 2 minutes");
        ok = false;  // shortcut: if it still runs later these files are imported twice; rekordbox skips duplicates
      }
      if (ok) {
        for (const std::string& p : ready) now[p].imported = true;
        last = newest;
        IniSet("Import", "LastImport", std::to_string(last).c_str());
      }
    }
    known.swap(now);
  }
}

void StartWatchFolders() {
  std::string v;
  for (int i = 1; i <= 9; ++i) {
    char key[16];
    snprintf(key, sizeof(key), "WatchFolder%d", i);
    if (!IniGet("Import", key, &v)) continue;
    while (!v.empty() && (v.back() == '/' || v.back() == ' ')) v.pop_back();
    if (v.empty()) continue;
    if (v[0] == '~') v = std::string(NSHomeDirectory().UTF8String) + v.substr(1);
    struct stat st;
    if (stat(v.c_str(), &st) != 0 || !S_ISDIR(st.st_mode)) {
      Log("watch folder %s not found - skipped", v.c_str());
      continue;
    }
    g_watchDirs.push_back(v);
    Log("watching %s for new tracks", v.c_str());
  }
  if (g_watchDirs.empty()) return;
  if (!ResolveImportApi()) return;
  if (IniGet("Import", "Playlist", &v)) g_importPlaylist = v;
  if (!g_importPlaylist.empty()) Log("new tracks go to playlist '%s'", g_importPlaylist.c_str());
  g_watchIntervalSec = std::clamp(IniInt("Import", "IntervalSeconds", 5), 1, 3600);
  std::thread(WatchThread).detach();
}


// ---------------------------------------------------------------- request playlist
//
// [Requests] Pipe=1 (default): requests.sock next to StemMixer.ini takes line
// commands from LEDroom's party song requests (macOS twin of the Windows pipe
// \\.\pipe\StemMixerRequests in src/stemmixer.cpp, same protocol). One UTF-8
// line in, one line out:
//   PING                          -> OK StemMixer <rekordbox version>
//   ADD <playlist>\t<file path>   -> OK <playlist id> <import result> | OK <id> already | ERR <reason>
// ADD runs rekordbox's own import (the watch folders' call) on the main thread.

// Main thread (rekordbox's db and importer are single-threaded).
std::string RunAddToPlaylist(const std::string& playlist, const std::string& path) {
  if (playlist.empty() || path.empty()) return "ERR usage: ADD <playlist>\\t<file path>";
  struct stat st;
  if (stat(path.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) return "ERR file not found";
  if (!IsAudioFile(path.c_str())) return "ERR not an audio file";
  void* settings = g_imp.settings();
  if (settings && g_imp.isProtected(settings)) return "ERR library protection is on";
  unsigned id = PlaylistIdByName(playlist);
  if (!id) return "ERR playlist not found";
  // A track already in the playlist must not reach the importer: rekordbox then
  // opens a modal "duplicates" dialog that blocks the main thread until clicked.
  // nocase: APFS is case-insensitive by default, so a path may differ in case.
  long long content = QueryMasterDb(
      "select ID from djmdContent where rb_local_deleted = 0 and FolderPath = ? collate nocase", {path});
  if (content > 0 &&
      QueryMasterDb("select count(ID) from djmdSongPlaylist where rb_local_deleted = 0 and PlaylistID = ? and ContentID = ?",
                    {std::to_string(id), std::to_string(content)}) > 0)
    return "OK " + std::to_string(id) + " already";
  int r = 0;
  if (!ImportFiles({path}, id, &r)) return "ERR rekordbox import failed";
  Log("requests: added to playlist '%s' (%u), rekordbox returned %d", playlist.c_str(), id, r);
  return "OK " + std::to_string(id) + " " + std::to_string(r);
}

// One command line -> one reply line (client thread).
std::string RunRequestLine(const std::string& line) {
  if (line == "PING") {
    NSString* v = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
    return std::string("OK StemMixer ") + (v ? v.UTF8String : "?");
  }
  if (line.rfind("ADD ", 0) != 0) return "ERR unknown command";
  size_t tab = line.find('\t', 4);
  if (tab == std::string::npos) return "ERR usage: ADD <playlist>\\t<file path>";
  // shared: the main thread may still finish the job after a timeout here
  auto reply = std::make_shared<std::string>();
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  std::string playlist = line.substr(4, tab - 4), path = line.substr(tab + 1);
  dispatch_async(dispatch_get_main_queue(), ^{
    *reply = RunAddToPlaylist(playlist, path);
    dispatch_semaphore_signal(done);
  });
  if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC)) != 0)
    return "ERR rekordbox did not answer within 60 s";
  return *reply;
}

// One connected client: lines in, replies out, until it disconnects.
void RequestClient(int c) {
  std::string line;
  bool tooLong = false;
  char buf[1024];
  ssize_t got;
  while ((got = read(c, buf, sizeof(buf))) > 0)
    for (ssize_t i = 0; i < got; ++i) {
      if (buf[i] == '\r') continue;
      if (buf[i] != '\n') {
        if (line.size() < 4096) line += buf[i];
        else tooLong = true;
        continue;
      }
      std::string reply = (tooLong ? std::string("ERR line too long") : RunRequestLine(line)) + "\n";
      line.clear();
      tooLong = false;
      if (write(c, reply.data(), reply.size()) < 0) break;
    }
  close(c);
}

void RequestSocketThread(std::string path) {
  sockaddr_un addr{};
  addr.sun_family = AF_UNIX;
  if (path.size() >= sizeof(addr.sun_path)) {
    Log("requests: socket path too long (%s), request playlist off", path.c_str());
    return;
  }
  strlcpy(addr.sun_path, path.c_str(), sizeof(addr.sun_path));
  // a socket that still accepts belongs to another running StemMixer; one that refuses is stale
  int probe = socket(AF_UNIX, SOCK_STREAM, 0);
  bool live = probe >= 0 && connect(probe, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0;
  if (probe >= 0) close(probe);
  if (live) {
    Log("requests: another StemMixer serves %s - request playlist off here", path.c_str());
    return;
  }
  unlink(path.c_str());
  int srv = socket(AF_UNIX, SOCK_STREAM, 0);
  bool ok = srv >= 0 && bind(srv, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0;
  if (!ok || listen(srv, 8) != 0) {
    Log("requests: cannot listen on %s (errno %d), request playlist off", path.c_str(), errno);
    if (srv >= 0) close(srv);
    return;
  }
  chmod(path.c_str(), 0600);  // only this user's processes may add tracks
  Log("requests: %s ready", path.c_str());
  // each client its own thread: LEDroom's status PING must not wait behind an ADD
  for (int c; (c = accept(srv, nullptr, nullptr)) >= 0 || errno == EINTR;)
    if (c >= 0) std::thread(RequestClient, c).detach();
  close(srv);
}

void StartRequestSocket() {
  if (!IniInt("Requests", "Pipe", 1)) return;
  if (!g_imp.importFile && !ResolveImportApi()) {
    Log("requests: rekordbox import functions not found - request playlist off");
    return;
  }
  std::string path = g_iniPath;
  path = path.substr(0, path.rfind('/') + 1) + "requests.sock";
  std::thread(RequestSocketThread, path).detach();
}


// ---------------------------------------------------------------- component tree dump
//
// Ctrl+Option+D writes rekordbox's JUCE component tree to the log (class, name,
// bounds relative to the parent, visibility). Used to map the macOS layout.

// JUCE 7 juce::Component as compiled into rekordbox for macOS.
constexpr uint32_t kCompName = 0x08;    // juce::String
constexpr uint32_t kCompParent = 0x30;  // Component*
constexpr uint32_t kCompBounds = 0x38;  // Rectangle<int> relative to the parent
constexpr uint32_t kCompChildren = 0x58, kCompChildCount = 0x64;
constexpr uint32_t kCompFlags = 0xe8;   // bit 1 = visible
constexpr uint32_t kPeerComponent = 0x08;  // ComponentPeer: vtable, Component&

std::string ClassOf(uintptr_t obj) {
  uintptr_t vt = 0, ti = 0;
  const char* mangled = nullptr;
  if (!SafeRead(obj, &vt) || !SafeRead(vt - 8, &ti) || !SafeRead(ti + 8, &mangled) || !mangled) return "?";
  char buf[160];
  for (int i = 0; i < int(sizeof(buf)) - 1; ++i)
    if (!SafeRead(uintptr_t(mangled) + i, &buf[i]) || !buf[i]) {
      buf[i] = 0;
      break;
    }
  buf[sizeof(buf) - 1] = 0;
  int status = 0;
  char* dem = abi::__cxa_demangle(buf, nullptr, nullptr, &status);
  std::string r = status == 0 && dem ? dem : buf;
  free(dem);
  return r;
}

std::string NameOf(uintptr_t comp) {
  uintptr_t text = 0;
  char buf[64] = "";
  if (SafeRead(comp + kCompName, &text) && text)
    for (int i = 0; i < 63; ++i)
      if (!SafeRead(text + i, &buf[i]) || !buf[i]) break;
  buf[63] = 0;
  return buf;
}

void DumpComp(uintptr_t comp, int depth, int ox, int oy, int* lines) {
  int b[4] = {};
  uint32_t flags = 0;
  uintptr_t kids = 0;
  int n = 0;
  if (depth > 30 || *lines > 4000 || !SafeRead(comp + kCompBounds, &b) || !SafeRead(comp + kCompFlags, &flags)) return;
  bool visible = flags & 2;
  ++*lines;
  Log("%*s%s '%s' %p rel %d,%d abs %d,%d size %dx%d%s", depth * 2, "", ClassOf(comp).c_str(), NameOf(comp).c_str(),
      (void*)comp, b[0], b[1], ox + b[0], oy + b[1], b[2], b[3], visible ? "" : " hidden");
  if (!visible || !SafeRead(comp + kCompChildren, &kids) || !SafeRead(comp + kCompChildCount, &n) || !kids || n <= 0 || n > 2000)
    return;
  for (int i = 0; i < n; ++i) {
    uintptr_t kid = 0;
    if (SafeRead(kids + i * 8, &kid) && kid) DumpComp(kid, depth + 1, ox + b[0], oy + b[1], lines);
  }
}

// juce::Component shown in an NSWindow, or 0: JUCE's NSView subclass keeps its
// ComponentPeer in the ivar "owner".
uintptr_t TopComponentOf(NSWindow* w) {
  NSView* v = w.contentView;
  Ivar iv = v ? class_getInstanceVariable(object_getClass(v), "owner") : nullptr;
  uintptr_t peer = 0, comp = 0;
  if (!iv || !SafeRead(uintptr_t((__bridge void*)v) + ivar_getOffset(iv), &peer) || !peer ||
      !SafeRead(peer + kPeerComponent, &comp))
    return 0;
  return comp;
}

// ---------------------------------------------------------------- quiet imports
//
// [Import] HideProgress=1 (default): macOS twin of src/stemmixer.cpp's quiet imports. rekordbox's
// "Preparing..." window and its import progress window don't show for StemMixer's own imports
// (watch folders, LEDroom's request playlist), so a track arriving mid-set doesn't pop a window
// over the decks. rekordbox's own imports (File > Import, drag and drop) are not touched: only
// small JUCE windows ("Preparing..." or untitled; a titled one may be a question) ordered in
// while ImportFiles runs, or kQuietTailSec after it. They stay ordered in, only transparent and
// click-through: hiding "Preparing..." ends rekordbox's modal loop and cancels the import
// (Windows 7.2.20: every ADD returned -1). One still open after kQuietMaxSec is shown again.
// shortcut: titles and sizes are the Windows 7.2.20 ones, unconfirmed on macOS; every window
// seen during an import is logged, so a live import shows whether they match.

using OrderWindowFn = void (*)(id self, SEL cmd, NSWindowOrderingMode place, NSInteger other);
OrderWindowFn g_origOrderWindow = nullptr;

void QuietOrderWindow(id self, SEL cmd, NSWindowOrderingMode place, NSInteger other) {
  NSWindow* w = self;
  if (place != NSWindowOut && !w.visible && w != g_panelWindow &&
      CFAbsoluteTimeGetCurrent() < g_quietUntil && TopComponentOf(w)) {
    NSString* title = w.title ?: @"";
    NSSize size = w.frame.size;
    bool quiet = (!title.length || [title isEqualToString:@"Preparing..."]) && size.width <= 400 &&
                 size.height <= 260;
    Log("quiet imports: window '%s' %.0fx%.0f during an import - %s", title.UTF8String, size.width, size.height,
        quiet ? "kept out of sight" : "shown (not an import window)");
    if (quiet) {
      w.alphaValue = 0;
      w.ignoresMouseEvents = YES;
      w.hasShadow = NO;
      __weak NSWindow* weak = w;
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, int64_t(kQuietMaxSec * NSEC_PER_SEC)),
                     dispatch_get_main_queue(), ^{
                       NSWindow* still = weak;
                       if (!still || !still.visible || still.alphaValue != 0) return;
                       still.alphaValue = 1;
                       still.ignoresMouseEvents = NO;
                       still.hasShadow = YES;
                       Log("quiet imports: '%s' still open after %.0f s - shown again", still.title.UTF8String,
                           kQuietMaxSec);
                     });
    }
  }
  g_origOrderWindow(self, cmd, place, other);
}

// Main thread, before the first import.
void StartQuietImports() {
  if (!IniInt("Import", "HideProgress", 1)) return;
  // JUCE shows a window with orderFront:, which AppKit runs through orderWindow:relativeTo:
  Method m = class_getInstanceMethod([NSWindow class], @selector(orderWindow:relativeTo:));
  if (!m) {
    Log("quiet imports: -[NSWindow orderWindow:relativeTo:] not found - import windows will show");
    return;
  }
  g_origOrderWindow = reinterpret_cast<OrderWindowFn>(
      method_setImplementation(m, reinterpret_cast<IMP>(&QuietOrderWindow)));
  g_quietImports = true;
  Log("quiet imports: on (rekordbox's import windows kept out of sight for StemMixer's own imports)");
}

void DumpComponentTree() {
  Log("---- component tree dump (macOS %s) ----", NSProcessInfo.processInfo.operatingSystemVersionString.UTF8String);
  for (NSWindow* w in NSApp.windows) {
    if (!w.visible || w == g_panelWindow) continue;
    Log("window '%s' class %s frame %.0f,%.0f %.0fx%.0f content %.0fx%.0f scale %.1f", w.title.UTF8String,
        object_getClassName(w.contentView), w.frame.origin.x, w.frame.origin.y, w.frame.size.width, w.frame.size.height,
        w.contentView.bounds.size.width, w.contentView.bounds.size.height, w.backingScaleFactor);
    uintptr_t top = TopComponentOf(w);
    if (!top) {
      Log("  (no JUCE component found)");
      continue;
    }
    int lines = 0;
    DumpComp(top, 1, 0, 0, &lines);
  }
  Log("---- end of dump ----");
}

// ---------------------------------------------------------------- in-mixer stem knobs: layout
//
// As on Windows: in the 2-deck layout PlayerPanelL::resized leaves a 112 px gap
// between the decks for the mixer. That constant is patched to 192, and a hook on
// MixerControlPanel::resized hands the mixer its original 112 px, centred, so a
// free 40 px column remains on each side of it for the stem knobs.
//
// Patching code needs the com.apple.security.cs.disable-executable-page-protection
// entitlement (mac/install.sh adds it to the copy); without it a patched page
// would get rekordbox killed, so nothing is patched then.

constexpr int kMixerGap = 112, kStemColumnW = 40, kMixerGapWide = kMixerGap + 2 * kStemColumnW;
constexpr uint32_t kMixerDeckRects = 0x2e0;  // Array<Rectangle<int>> deck areas: data, +0xc count
constexpr uint32_t kMixerBox = 0x3c0;        // Rectangle<int>: the mixer area, relative to the panel
constexpr uint32_t kMovW9Gap = 0x52800e09;   // mov w9, #0x70
constexpr uint32_t kMovW9Wide = 0x52800009 | (uint32_t(kMixerGapWide) << 5);

using ResizedFn = void (*)(void* self);
using IsShowingFn = bool (*)(const void* comp);
using Is4StemsFn = bool (*)(const void* settings);
ResizedFn g_origMixerResized = nullptr;
IsShowingFn g_isShowing = nullptr;
Is4StemsFn g_is4Stems = nullptr;
SettingsFn g_settingsInstance = nullptr;
std::atomic<uintptr_t> g_mixerPanel{0};
std::atomic<bool> g_layoutWide{false};

void UpdateStrips();  // main thread

bool HasEntitlement(CFStringRef name) {
  SecTaskRef task = SecTaskCreateFromSelf(nullptr);
  if (!task) return false;
  CFTypeRef v = SecTaskCopyValueForEntitlement(task, name, nullptr);
  bool on = v && CFGetTypeID(v) == CFBooleanGetTypeID() && CFBooleanGetValue(CFBooleanRef(v));
  if (v) CFRelease(v);
  CFRelease(task);
  return on;
}

// Replaces one instruction. Only at load time: while the page is writable it is
// not executable, so no other thread may be running code in it.
bool PatchCode(uintptr_t addr, uint32_t expect, uint32_t value) {
  uint32_t cur = 0;
  if (!SafeRead(addr, &cur) || cur != expect) return false;
  mach_vm_address_t page = addr & ~mach_vm_address_t(vm_page_size - 1);
  if (mach_vm_protect(mach_task_self(), page, vm_page_size, false, VM_PROT_READ | VM_PROT_WRITE | VM_PROT_COPY) != KERN_SUCCESS)
    return false;
  *reinterpret_cast<volatile uint32_t*>(addr) = value;
  mach_vm_protect(mach_task_self(), page, vm_page_size, false, VM_PROT_READ | VM_PROT_EXECUTE);
  sys_icache_invalidate(reinterpret_cast<void*>(addr), 4);
  return true;
}

// Address of each occurrence of `seq` (instruction words) in [start, start + len).
std::vector<uintptr_t> FindCode(uintptr_t start, size_t len, const std::vector<uint32_t>& seq) {
  std::vector<uintptr_t> hits;
  for (uintptr_t p = start; p + seq.size() * 4 <= start + len; p += 4) {
    bool match = true;
    for (size_t i = 0; i < seq.size() && match; ++i) {
      uint32_t w = 0;
      match = SafeRead(p + i * 4, &w) && w == seq[i];
    }
    if (match) hits.push_back(p);
  }
  return hits;
}

void HookMixerResized(void* self) {
  auto p = reinterpret_cast<uintptr_t>(self);
  uintptr_t data = 0;
  int n = 0, saved[8];
  bool wide = false;
  if (SafeRead(p + kMixerDeckRects, &data) && SafeRead(p + kMixerDeckRects + 0xc, &n) && data && n == 2) {
    auto r = reinterpret_cast<int*>(data);  // Rectangle<int> {x, y, w, h} x 2
    if (r[4] - (r[0] + r[2]) == kMixerGapWide) {
      memcpy(saved, r, sizeof(saved));
      r[2] += kStemColumnW;  // left deck area reaches into the gap
      r[4] -= kStemColumnW;  // right deck area too
      r[6] += kStemColumnW;
      wide = true;
    }
  }
  g_origMixerResized(self);
  if (wide) memcpy(reinterpret_cast<int*>(data), saved, sizeof(saved));
  g_mixerPanel = p;
  g_layoutWide = wide;
  dispatch_async(dispatch_get_main_queue(), ^{ UpdateStrips(); });
}

bool InstallLayoutPatch() {
  std::map<std::string, uintptr_t> s = {
      {"__ZN6djplay15PlayerComponent12PlayerPanelL7resizedEv", 0},
      {"__ZN17MixerControlPanel7resizedEv", 0},
      {"__ZTV17MixerControlPanel", 0},
      {"__ZNK4juce9Component9isShowingEv", 0},
      {"__ZN6djplay9SettingIF11getInstanceEv", 0},
      {"__ZNK6djplay9SettingIF14is4StemsEnableEv", 0},
  };
  if (!ResolveSymbols(&s)) return false;
  for (auto& [name, addr] : s)
    if (!addr) {
      Log("symbol %s not found", name.c_str());
      return false;
    }
  if (!HasEntitlement(CFSTR("com.apple.security.cs.disable-executable-page-protection"))) {
    Log("entitlement disable-executable-page-protection missing (re-run mac/install.sh)");
    return false;
  }
  g_isShowing = reinterpret_cast<IsShowingFn>(s["__ZNK4juce9Component9isShowingEv"]);
  g_settingsInstance = reinterpret_cast<SettingsFn>(s["__ZN6djplay9SettingIF11getInstanceEv"]);
  g_is4Stems = reinterpret_cast<Is4StemsFn>(s["__ZNK6djplay9SettingIF14is4StemsEnableEv"]);
  // The two 2-deck gap choices in PlayerPanelL::resized: "mixer shown ? 112 : 3"
  // and "flag ? 112 : 196". Both become 192; the mixer hook checks the real gap.
  uintptr_t fn = s["__ZN6djplay15PlayerComponent12PlayerPanelL7resizedEv"];
  auto a = FindCode(fn, 0x6500, {kMovW9Gap, 0x7100031f, 0x1a881128});              // cmp w24,#0 / csel w8,w9,w8,ne
  auto b = FindCode(fn, 0x6500, {kMovW9Gap, 0x5280188a, 0x7100011f, 0x1a890157});  // mov w10,#0xc4 / cmp / csel w23
  if (a.size() != 1 || b.size() != 1) {
    Log("mixer gap code not found (%zu/%zu matches)", a.size(), b.size());
    return false;
  }
  // The vtable slot holding MixerControlPanel::resized.
  uintptr_t vt = s["__ZTV17MixerControlPanel"], slot = 0;
  for (uintptr_t q = vt; q < vt + 0x800 && !slot; q += 8) {
    uintptr_t v = 0;
    if (SafeRead(q, &v) && v == s["__ZN17MixerControlPanel7resizedEv"]) slot = q;
  }
  if (!slot) {
    Log("MixerControlPanel::resized not in its vtable");
    return false;
  }
  if (!PatchCode(a[0], kMovW9Gap, kMovW9Wide) || !PatchCode(b[0], kMovW9Gap, kMovW9Wide)) {
    Log("mixer gap patch failed");
    return false;
  }
  g_origMixerResized = reinterpret_cast<ResizedFn>(s["__ZN17MixerControlPanel7resizedEv"]);
  return WritePointer(reinterpret_cast<uintptr_t*>(slot), reinterpret_cast<uintptr_t>(&HookMixerResized));
}

// ---- update popup ([Update] BlockAutoCheck, default 1). rekordbox starts its
// update manager ("Upmgr rekordbox.app" in Contents/MacOS, which shows the
// new-version window) through launchUpmgr(const juce::String& args) from two
// places (every bl to it in the binary): MainAppWindow::onUiInitialized()+0x1d4
// with "-ua" at startup (skipped only under a debugger:
// +0x1b8: bl juce::Process::isRunningUnderDebugger() / tbnz w0, #0, ...) and the
// menu command in MainComponent::perform with "-u". Only the automatic one is
// NOPed, after checking that its argument is the "-ua" string:
//   +0x1c0: adrp x1, ... / +0x1c4: add x1, x1, #0x373 (-> "-ua") /
//   +0x1cc: bl juce::String::String(char const*) / +0x1d4: bl launchUpmgr
// The original rekordbox.app keeps updating normally; only this copy is patched.
constexpr uint32_t kArm64Nop = 0xd503201f;

uintptr_t BlTarget(uintptr_t p, uint32_t w) {  // 0 unless w is "bl imm26"
  if ((w & 0xfc000000) != 0x94000000) return 0;
  int64_t imm = w & 0x03ffffff;
  if (imm & 0x02000000) imm -= 0x04000000;
  return p + imm * 4;
}

// The C string an "adrp x1 / add x1, x1, #imm" pair just before p builds, or null.
const char* X1StringBefore(uintptr_t p) {
  for (uintptr_t q = p - 4; q >= p - 0x20; q -= 4) {
    uint32_t adrp = 0, add = 0;
    if (!SafeRead(q, &adrp) || !SafeRead(q + 4, &add)) return nullptr;
    if ((adrp & 0x9f00001f) != 0x90000001 || (add & 0xffc003ff) != 0x91000021) continue;  // adrp x1 / add x1, x1, #imm12
    int64_t imm = (int64_t((adrp >> 5) & 0x7ffff) << 2) | ((adrp >> 29) & 3);
    if (imm & (int64_t(1) << 20)) imm -= int64_t(1) << 21;
    return reinterpret_cast<const char*>((q & ~uintptr_t(0xfff)) + (imm << 12) + ((add >> 10) & 0xfff));
  }
  return nullptr;
}

// ---- browse guard. rekordbox crashes (EXC_BAD_ACCESS at 0x100, seen live with the
// DDJ-FLX4, right after a 2/4-deck layout switch) when a controller event reaches a
// browser that has no tree yet. A layout rebuild makes a new browser and its device
// at once (WidgetBrowse::createObject deletes the old BrowseMain and constructs a new
// one; the BrowseBasicView constructor calls createDevice):
//   djplay::WidgetBrowse::createObject(djplay::WidgetBrowseParameter*)+0xcc: bl browse::BrowseMain::BrowseMain()
//   browse::BrowseBasicView::BrowseBasicView(browse::BrowseMain&)+0x17c: bl browse::BrowseBasicView::createDevice()
// but the tree and list managers are only set by initBrowseComponent, which only a
// database message calls, behind a run-once flag:
//   browse::BrowseBasicView::dbMessageUpdateItem(db::DBCommonMessage*)+0x11c: bl browse::BrowseBasicView::initBrowseComponent()
//   browse::BrowseBasicView::initBrowseComponent()+0x3d0: str x20, [x19, #0x270]
//   browse::BrowseBasicView::initBrowseComponent()+0x410: str x20, [x19, #0x268]
// Every handler reads them without a null check, e.g. a BROWSE turn:
//   browse::BrowseBasicView::eventRelativeValueChanged(djplay::DeviceObject*, int)+0xd4: bl browse::BrowseBasicView::exitTextEdit()
//   browse::BrowseBasicView::exitTextEdit()+0x18: ldr x0, [x0, #0x270] /
//   +0x1c: bl browse::BrowseTreeManager::getTree() const
//   browse::BrowseTreeManager::getTree() const: ldr x0, [x0, #0x100]
// a BROWSE press or LOAD:
//   browse::BrowseBasicView::eventForward()+0x34: ldr x0, [x19, #0x270]
//   browse::BrowseBasicView::eventBack()+0x18: ldr x0, [x0, #0x268]
//   browse::BrowseBasicView::eventLoad(int)+0x18: ldr x0, [x0, #0x268]
//   browse::BrowseBasicView::getFocusedListView()+0x10: ldr x0, [x0, #0x268]
// The guard drops the event while either pointer is null (nothing could happen but
// the crash). It replaces both BrowseBasicView vtable entries of each of the three
// device handlers: the function and the DeviceComponent-in-BrowseBasicView thunk
// (how DeviceComponent dispatches), e.g.
//   non-virtual thunk to browse::BrowseBasicView::eventOnChanged(djplay::DeviceObject*, bool): sub x0, x0, #0xf0
constexpr uint32_t kBrowseListManager = 0x268, kBrowseTreeManager = 0x270, kBrowseDeviceBase = 0xf0;
uintptr_t g_browseOrig[3][2] = {};  // [relative, absolute, onChanged][function, thunk]

bool BrowseReady(uintptr_t view) {
  uintptr_t tree = 0, list = 0;
  if (SafeRead(view + kBrowseTreeManager, &tree) && tree && SafeRead(view + kBrowseListManager, &list) && list)
    return true;
  static double lastLog = 0;  // a spun knob sends many turns: log at most every 5 s
  double now = CFAbsoluteTimeGetCurrent();
  if (now - lastLog > 5) lastLog = now, Log("browse guard: controller event dropped (the browser has no tree yet)");
  return false;
}
template <int Handler, int Thunk, typename Arg>
void HookBrowse(uintptr_t self, void* obj, Arg value) {
  if (BrowseReady(Thunk ? self - kBrowseDeviceBase : self))
    reinterpret_cast<void (*)(uintptr_t, void*, Arg)>(g_browseOrig[Handler][Thunk])(self, obj, value);
}

void InstallBrowseGuard() {
  const char* vtSym = "__ZTVN6browse15BrowseBasicViewE";
  const char* names[3][2] = {
      {"__ZN6browse15BrowseBasicView25eventRelativeValueChangedEPN6djplay12DeviceObjectEi",
       "__ZThn240_N6browse15BrowseBasicView25eventRelativeValueChangedEPN6djplay12DeviceObjectEi"},
      {"__ZN6browse15BrowseBasicView25eventAbsoluteValueChangedEPN6djplay12DeviceObjectEi",
       "__ZThn240_N6browse15BrowseBasicView25eventAbsoluteValueChangedEPN6djplay12DeviceObjectEi"},
      {"__ZN6browse15BrowseBasicView14eventOnChangedEPN6djplay12DeviceObjectEb",
       "__ZThn240_N6browse15BrowseBasicView14eventOnChangedEPN6djplay12DeviceObjectEb"},
  };
  const uintptr_t hooks[3][2] = {
      {uintptr_t(&HookBrowse<0, 0, int>), uintptr_t(&HookBrowse<0, 1, int>)},
      {uintptr_t(&HookBrowse<1, 0, int>), uintptr_t(&HookBrowse<1, 1, int>)},
      {uintptr_t(&HookBrowse<2, 0, bool>), uintptr_t(&HookBrowse<2, 1, bool>)},
  };
  std::map<std::string, uintptr_t> s = {{vtSym, 0}};
  for (auto& h : names) s[h[0]] = 0, s[h[1]] = 0;
  ResolveSymbols(&s);
  uintptr_t vt = s[vtSym];
  uintptr_t slot[3][2] = {};
  for (int h = 0; h < 3; ++h)
    for (int t = 0; t < 2; ++t) {
      uintptr_t fn = s[names[h][t]];
      if (!vt || !fn) {
        Log("browse guard: BrowseBasicView symbols not found - not installed");
        return;
      }
      // exactly one vtable entry of each in the vtable group (7.2.20: +0x1e8 / +0x238 for
      // the BROWSE turn), else leave it alone
      int hits = 0;
      for (uintptr_t p = vt; p < vt + 0x800; p += 8) {
        uintptr_t v = 0;
        if (!SafeRead(p, &v)) break;
        if (v == fn) slot[h][t] = p, ++hits;
      }
      if (hits != 1) {
        Log("browse guard: unexpected vtable (%d entries of %s) - not installed", hits, names[h][t]);
        return;
      }
      g_browseOrig[h][t] = fn;
    }
  for (int h = 0; h < 3; ++h)
    for (int t = 0; t < 2; ++t)
      if (!WritePointer(reinterpret_cast<uintptr_t*>(slot[h][t]), hooks[h][t])) {
        Log("browse guard: vtable write refused - not installed");
        return;
      }
  Log("browse guard: on (BrowseBasicView vtable +0x%lx +0x%lx +0x%lx / +0x%lx +0x%lx +0x%lx)", slot[0][0] - vt,
      slot[1][0] - vt, slot[2][0] - vt, slot[0][1] - vt, slot[1][1] - vt, slot[2][1] - vt);
}

void InstallUpdateBlock() {
  if (!IniInt("Update", "BlockAutoCheck", 1)) {
    Log("update check: automatic Upmgr launch allowed ([Update] BlockAutoCheck=0)");
    return;
  }
#if !defined(__aarch64__)
  Log("update check: the block decodes arm64 code only - not blocked on this architecture");
  return;
#endif
  if (!HasEntitlement(CFSTR("com.apple.security.cs.disable-executable-page-protection"))) {
    Log("update check: entitlement disable-executable-page-protection missing (re-run mac/install.sh) - not blocked");
    return;
  }
  std::map<std::string, uintptr_t> s = {{"__ZN13MainAppWindow15onUiInitializedEv", 0}, {"__Z11launchUpmgrRKN4juce6StringE", 0}};
  ResolveSymbols(&s);
  uintptr_t fn = s["__ZN13MainAppWindow15onUiInitializedEv"], launch = s["__Z11launchUpmgrRKN4juce6StringE"];
  if (!fn || !launch) {
    Log("update check: onUiInitialized / launchUpmgr symbols not found - not blocked");
    return;
  }
  std::vector<uintptr_t> hits;
  uint32_t word = 0;
  for (uintptr_t p = fn; p < fn + 0x1000; p += 4) {
    uint32_t w = 0;
    if (!SafeRead(p, &w) || BlTarget(p, w) != launch) continue;
    char arg[4] = {};
    const char* str = X1StringBefore(p);
    if (str && SafeRead(reinterpret_cast<uintptr_t>(str), &arg) && !memcmp(arg, "-ua", 4)) hits.push_back(p), word = w;
  }
  if (hits.size() != 1 || !PatchCode(hits[0], word, kArm64Nop)) {
    Log("update check: unexpected code at the Upmgr launch (%zu matches) - not blocked", hits.size());
    return;
  }
  Log("update check: automatic Upmgr launch blocked ([Update] BlockAutoCheck=1, onUiInitialized+0x%lx)", hits[0] - fn);
}

// ---- 1 ms echo. BEAT < on ECHO's shortest step (1/16) goes one step further, to
// 1 ms (the DJM's TIME minimum, Garrix-style builds); BEAT > from there is
// rekordbox's own: back to 1/16. ECHO's steps are an
// effectGui::FxBeatParameter (7.2.20 arm64):
//   createInstances+0x6dc..: "echo" gets nums {1,1,1,1,3,1,2,4,8,16} / dens {16,8,4,2,4,1,1,1,1,1}
//   +0x00 flags (bit 0 = has a ms mode, getTimeMsec+0x4: tbz w8, #0; bit 16 = reversed list, beatDown+0x64: tbnz w8, #0x10)
//   +0x04 ms mode on (getTimeMsec+0x8: ldr w8, [x0, #4])  +0x2c its ms (getTimeMsec+0x10: ldr w0, [x0, #0x2c])
//   +0x28 step index (beatDown+0x60: ldr w9, [x0, #0x28])  +0x38 juce::String effect name (create: add x22, x20, #0x38)
// In ms mode the panel sends getTimeMsec() to the FX unit (setBeatParamToFxUnit+0x40) and
// the label reads "<ms>ms" (getText); the echo DSP takes 1..4000 ms (BeatFxEcho ctor:
// EchoCore(.., 1.0, 4000.0)). rekordbox's own ms floor (encoder) is 10, so only this
// hook gets to 1 (live 2026-12-20: DelayModule::setDelayTime from EchoCore got 1.00 ms;
// no 10 ms floor on that path, only ReverseEchoCore clamps to 10). FxBeatParameter::beatDown is not virtual: its one bl in each panel's
// beatDown (single, multi) is pointed at a jump stub that calls HookBeatDown.
//   +0x30 / +0x34 ms floor / ceiling (timeEncoder+0x1c8: ldr w10, [x19, #0x30] / +0x1d0: ldr w11, [x19, #0x34]; ECHO: create(.., 10, 4000, ..))
constexpr uint32_t kBeatFlags = 0x00, kBeatMsMode = 0x04, kBeatIndex = 0x28, kBeatMs = 0x2c, kBeatMinMs = 0x30,
                   kBeatName = 0x38;

void (*g_beatDown)(void*, double) = nullptr;

bool IsEchoBeat(char* p) {
  const char* name = nullptr;
  char text[5] = {};
  return SafeRead(uintptr_t(p + kBeatName), &name) && SafeRead(uintptr_t(name), &text) && !strncasecmp(text, "echo", 5);
}

void HookBeatDown(void* param, double bpm) {
  auto p = static_cast<char*>(param);
  auto at = [p](uint32_t off) -> int32_t& { return *reinterpret_cast<int32_t*>(p + off); };
  if ((at(kBeatFlags) & 0x10001) == 1 && IsEchoBeat(p)) {
    if (!at(kBeatMsMode) && at(kBeatIndex) == 0) {
      at(kBeatMinMs) = 1;  // timeEncoder clamps +0x2c to [+0x30, +0x34]; ECHO's +0x30 is 10
      at(kBeatMs) = 1;
      at(kBeatMsMode) = 1;
      return;
    }
    if (at(kBeatMsMode) && at(kBeatMs) <= 1) return;  // already at the bottom
  }
  g_beatDown(param, bpm);
}

// An executable "ldr x16, #8 / br x16 / .quad target" within bl reach (128 MB) of lo..hi.
uintptr_t JumpStubNear(uintptr_t lo, uintptr_t hi, void* target) {
  const uintptr_t reach = 120u << 20;
  for (uintptr_t hint = (hi & ~uintptr_t(0xfffff)) + (1u << 20); hint < lo + reach; hint += 1u << 20) {
    void* m = mmap(reinterpret_cast<void*>(hint), vm_page_size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
    if (m == MAP_FAILED) continue;
    auto a = reinterpret_cast<uintptr_t>(m);
    if (a + 16 > lo + reach || a < hi) {
      munmap(m, vm_page_size);
      continue;
    }
    auto w = static_cast<uint32_t*>(m);
    w[0] = 0x58000050;  // ldr x16, #8
    w[1] = 0xd61f0200;  // br x16
    *reinterpret_cast<void**>(w + 2) = target;
    if (mprotect(m, vm_page_size, PROT_READ | PROT_EXEC) != 0) {
      munmap(m, vm_page_size);
      return 0;
    }
    sys_icache_invalidate(m, 16);
    return a;
  }
  return 0;
}

void InstallEchoMs() {
#if !defined(__aarch64__)
  Log("1 ms echo: arm64 only - off");
  return;
#endif
  if (!HasEntitlement(CFSTR("com.apple.security.cs.disable-executable-page-protection"))) {
    Log("1 ms echo: entitlement disable-executable-page-protection missing (re-run mac/install.sh) - off");
    return;
  }
  const char* names[] = {"__ZN9effectGui15FxBeatParameter8beatDownEd", "__ZN9effectGui20RbxSingleFxUnitPanel8beatDownEv",
                         "__ZN9effectGui19RbxMultiFxUnitPanel8beatDownEi"};
  std::map<std::string, uintptr_t> s;
  for (auto n : names) s[n] = 0;
  ResolveSymbols(&s);
  uintptr_t target = s[names[0]];
  uintptr_t site[2] = {};
  uint32_t word[2] = {};
  for (int i = 0; i < 2; ++i) {
    uintptr_t fn = s[names[i + 1]];
    int hits = 0;
    for (uintptr_t p = fn; fn && target && p < fn + 0x200; p += 4) {
      uint32_t w = 0;
      if (SafeRead(p, &w) && BlTarget(p, w) == target) site[i] = p, word[i] = w, ++hits;
    }
    if (hits != 1) {
      Log("1 ms echo: %s has %d calls to FxBeatParameter::beatDown, expected 1 - off", names[i + 1], hits);
      return;
    }
  }
  uintptr_t lo = std::min(site[0], site[1]), hi = std::max(site[0], site[1]);
  uintptr_t stub = JumpStubNear(lo, hi, reinterpret_cast<void*>(HookBeatDown));
  if (!stub) {
    Log("1 ms echo: no executable page within bl reach - off");
    return;
  }
  g_beatDown = reinterpret_cast<void (*)(void*, double)>(target);
  for (int i = 0; i < 2; ++i) {
    uint32_t bl = 0x94000000 | ((uint32_t((int64_t(stub) - int64_t(site[i])) >> 2)) & 0x03ffffff);
    if (!PatchCode(site[i], word[i], bl)) {
      Log("1 ms echo: patching %s failed%s", names[i + 1], i ? " (single-mode panel already patched)" : " - off");
      return;
    }
  }
  Log("1 ms echo: on (BEAT < below 1/16, single +0x%lx, multi +0x%lx)", site[0] - s[names[1]], site[1] - s[names[2]]);
}

bool FourStems() {
  void* st = g_settingsInstance ? g_settingsInstance() : nullptr;
  return st && g_is4Stems(st);
}

}  // namespace

// ---------------------------------------------------------------- deck state
//
// Shared memory for the Node package (node/) and tools/deckstate.py: same block
// and seqlock as Windows (src/deckstate.h), as POSIX shared memory. One writer per
// user session: an fcntl() write lock on deckstate.lock in the support folder (a
// second rekordbox process must never zero the live block). The segment outlives
// its writer, so readers test the lock with F_GETLK (without taking it) to tell a
// live block from a dead rekordbox's last one. A segment that already exists is
// not zeroed, only its seq made even. A value without Mac evidence keeps its
// kDsValid* bit clear.

DeckStateBlock* g_deckState = nullptr;
std::atomic<int> g_layoutDecks{0};  // set by the panel timer (main thread), 0 = unknown

// rekordbox 7.2.20 arm64, evidence quoted from the symbolized binary:
// DjPlayerUnit -> its DjSyncMasterBehavior. operator ISyncMaster*() loads it and
// returns the ISyncMaster base inside it:
//   __ZN6rbxfrm12DjPlayerUnitcvPNS_11ISyncMasterEEv+0x14: ldr x8, [x0, #0x2d8]
//   ...+0xdc: add x9, x8, #0xc0
// and that base sits at +0xc0 of the complete behavior (non-virtual thunk to
// DjSyncMasterBehavior::updatePlayHead(int): sub x0, x0, #0xc0).
constexpr uint32_t kUnitSyncMaster = 0x2d8;
// DjSyncMasterBehavior::updatePlayHead(int) fills the PlayHead at +0x108 that
// ISyncMaster::getPlayHead() returns (thunk: ldr x0, [x0, #0xe8] = +0x1a8;
// updatePlayHead+0x440: add x8, x19, #0x108 / +0x450: str x8, [x19, #0x1a8]).
// Windows (rb_7_2_20.h) has the same fields 0x10 higher.
//   tempo ratio, float (slider percent / 100), copied from the tempo control:
//     +0x44: ldr s0, [x8, #0xe4] / +0x48: str s0, [x19, #0x190]
//   BPM, double = grid BPM * (1 + ratio + nudge):
//     +0xd0: fcvt d0, s8 (s8 = [x19 + 0x190]) / +0xd8: fadd d8, d0, d1 (1.0) /
//     +0x118: fadd d8, d8, d1 (nudge [x8 + 0xe8]) / +0x11c: fmul d0, d0, d8 /
//     +0x120: str d0, [x19, #0x110]
//   playhead seconds, double = samples / source sample rate:
//     +0x45c: scvtf d0, w20 / +0x464: ldr s1, [x8, #0x1f0] / +0x470: fdiv d0, d0, d1 /
//     +0x474: str d0, [x19, #0x128]
constexpr uint32_t kBehTempoRatio = 0x190, kBehBpm = 0x110, kBehSeconds = 0x128;
// The player state (AudioPlayerState / DjPlayerState) behind *(beh + 0x40): its
// playing flag is the byte at +8.
//   updatePlayHead+0x478: ldr x8, [x19, #0x40] / +0x47c: ldr x0, [x8] /
//   +0x480: ldrb w8, [x0, #8] / +0x484: strb w8, [x19, #0x150]
//   AudioPlayerState::isPlayingNormaly() const+0xc: ldrb w8, [x0, #8] / cbz -> false
// *(beh + 0x40) points at the DjPlayerCore's DjPlayerState* member:
//   DjSyncMasterBehavior::DjSyncMasterBehavior(DjPlayerCore&)+0x48: add x8, x1, #0x2c8 /
//   +0x4c: stp x1, x8, [x0, #0x38]   (beh+0x38 = core, beh+0x40 = &core+0x2c8)
//   DjPlayerCore::DjPlayerCore(DjPlayerConfig const&, DjPlayerState*): mov x21, x2 /
//   str x21, [x19, #0x2c8]
// so the state's vtable is checked against DjPlayerState's before the read.
constexpr uint32_t kBehStateRef = 0x40, kStatePlaying = 0x8;
uintptr_t g_stateVtbl = 0;
// rekordbox's own liveness check before it uses such a pointer (same 3 lines in
// operator ISyncMaster*, refDjPlayerState, getPlayingPos): the virtual base
// (RefCountedObjEx) found through the vtable's vbase offset at -0x18 starts with
// this magic. ...+0x28: ldur x9, [x9, #-0x18] / ldr w9, [x8, x9] /
// mov w10, #0x5e28 / movk w10, #0x5e71, lsl #16 / cmp w9, w10
constexpr uint32_t kRefCountedMagic = 0x5e715e28;
uintptr_t g_unitVtbl = 0, g_behVtbl = 0;  // vtable address points, found at start

// contentId: djmdContent.ID of the deck's track, from its djplay::UiPlayer.
// Reached like browse::PlayerAccessor::getUiPlayer(ePlayerID):
//   +0x10: bl MainComponent::getInstance() / +0x14: ldr x0, [x0, #0x568] /
//   djplay::UiManager::getPlayer(ePlayerID) const: cmp w1, #3 / b.hi -> null /
//   add x8, x0, w1, uxtw #3 / ldr x0, [x8, #0x50]
// (MainComponent::getInstance() is a single load of its static: adrp / ldr / ret.)
constexpr uint32_t kMainUiManager = 0x568, kUiManagerPlayers = 0x50;
// UiPlayer+0x580 = SongInfo's id, the value the play history records:
//   UiPlayer::eventLoadFile+0x330: ldr x8, [x19, #0x4e0] (SongInfo*, = getSongInfo()) /
//   ldr w8, [x8, #8] / str w8, [x19, #0x580] / ldr x9, [x19, #0x5f8] /
//   stp w8, w22, [x9, #0x2c] (PlayHistoryManager id -> timerCallback:
//   ldr w1, [x19, #0x2c] / bl db::DatabaseIF::addTrackToPlayHistory(unsigned int))
//   UiPlayer::unloadSongFile(bool, bool, bool)+0x5a4: str wzr, [x19, #0x580]
// Not the PlayHistoryManager copy (Windows reads that one): its timerCallback
// zeroes it once the track has played for SettingIF::getCurrentPlayedTime()
// (stp wzr, wzr, [x19, #0x2c]), while +0x580 stays until unload.
constexpr uint32_t kUiPlayerContentId = 0x580;
uintptr_t g_uiPlayerVtbl = 0;

// Mixer values through DjMixerUnit's own const getters (0..1: trim / EQ raw / 255,
// faders raw / 1023, e.g. InputChannelGraph::getTrimPosition() const: fmul by
// 0x3b808081 = 1/255; getChannelFaderPosition(): 0x3a802008 = 1/1023).
// The unit as rbxfrm::DjUnitAudioGraph::getMixerState(int) const finds it:
//   +0x10: ldr w8, [x0, #0x474] (count) / +0x1c: ldr x8, [x0, #0x468] /
//   +0x20: ldr x8, [x8, w1, sxtw #3] / +0x24: add x9, x8, #0x188 (IDjMixerState)
// and djengine::DjEngineIF::getEqualizer uses mixer 0: mov w1, #0 / bl getMixerState,
// then calls slot +0xa0 = the IDjMixerState thunk of DjMixerUnit::getEqPosition
// (checked at runtime before any call). The thunks (__ZThn392_ = this - 0x188):
constexpr uint32_t kGraphMixersData = 0x468, kGraphMixersCount = 0x474, kMixerStateInUnit = 0x188;
constexpr uint32_t kMixerStateSlotEq = 0xa0;
// Channel graphs: std::vector begin / end in the unit; the getters bounds-check
// against it and answer 1.0 / -1.0 out of range, so we check first ourselves.
//   DjMixerUnit::getTrimPosition(EMixerChannelLine_t) const+0x4: ldr x10, [x0, #0x2e0] /
//   ldr x9, [x0, #0x2d8] / sub x10, x10, x9 / cmp x8, x10, asr #3 / b.hs -> -1.0
constexpr uint32_t kUnitChannelsBegin = 0x2d8, kUnitChannelsEnd = 0x2e0;

bool CreateDeckStateShm() {
  std::string lockPath = g_iniPath;
  lockPath = lockPath.substr(0, lockPath.rfind('/') + 1) + kDeckStateLockFile;
  int lock = open(lockPath.c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
  struct flock fl {};
  fl.l_type = F_WRLCK;
  fl.l_whence = SEEK_SET;  // l_start = l_len = 0: the whole file
  if (lock < 0) {
    Log("deck state: cannot open %s (errno %d) - deck state disabled", lockPath.c_str(), errno);
    return false;
  }
  if (fcntl(lock, F_SETLK, &fl) != 0) {
    Log("deck state: another StemMixer already publishes - this instance stays read-only");
    close(lock);
    return false;
  }  // on success the fd stays open (and locked) for the life of the process; nothing else here opens the file
  // every failure below closes it again: a held lock tells readers the block is live
  bool existed = false;
  int fd = shm_open(kDeckStateShmName, O_RDWR | O_CREAT | O_EXCL, 0600);
  if (fd < 0 && errno == EEXIST) {
    existed = true;
    fd = shm_open(kDeckStateShmName, O_RDWR, 0600);
  }
  struct stat st {};
  if (fd < 0 || fstat(fd, &st) != 0) {
    Log("deck state: shm_open failed (errno %d)", errno);
    if (fd >= 0) close(fd);
    close(lock);
    return false;
  }
  // macOS sets a segment's size once; an existing one keeps its size
  if (st.st_size < off_t(kDeckStateMappingSize) && ftruncate(fd, kDeckStateMappingSize) != 0) {
    Log("deck state: ftruncate failed (errno %d, size %lld)", errno, (long long)st.st_size);
    close(fd);
    close(lock);
    return false;
  }
  void* m = mmap(nullptr, kDeckStateMappingSize, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  close(fd);
  if (m == MAP_FAILED) {
    Log("deck state: mmap failed (errno %d)", errno);
    close(lock);
    return false;
  }
  g_deckState = static_cast<DeckStateBlock*>(m);
  if (existed) {
    if (g_deckState->seq & 1) __atomic_fetch_add(&g_deckState->seq, 1, __ATOMIC_SEQ_CST);
  } else {
    memset(g_deckState, 0, kDeckStateMappingSize);
  }
  g_deckState->magic = kDeckStateMagic;
  g_deckState->version = kDeckStateVersion;
  Log("deck state: shared memory ready%s", existed ? " (segment already open by a reader)" : "");
  return true;
}

// Block order VOCAL, INST, BASS, DRUMS (deckstate.h) -> index into kStemNames.
int StemOfBlockSlot(int slot) {
  static const char* order[4] = {"VOCAL", "INST", "BASS", "DRUMS"};
  for (int s = 0; s < kStems; ++s)
    if (!strcmp(kStemNames[s], order[slot])) return s;
  return -1;
}

// The live object's vtable is `vt` and its RefCountedObjEx virtual base carries the magic.
bool LiveObject(uintptr_t p, uintptr_t vt) {
  uintptr_t v = 0;
  intptr_t vbase = 0;
  uint32_t magic = 0;
  return p && !(p & 7) && vt && SafeRead(p, &v) && v == vt && SafeRead(v - 0x18, &vbase) &&
         SafeRead(p + vbase, &magic) && magic == kRefCountedMagic;
}

// Finds the address point of a class vtable from a live object: the first
// pointer-sized slot after offset-to-top / typeinfo / vbase offsets that `obj` uses.
uintptr_t AddressPointOf(uintptr_t vtSym, uintptr_t obj) {
  uintptr_t v = 0;
  if (!vtSym || !SafeRead(obj, &v)) return 0;
  return v >= vtSym + 0x10 && v <= vtSym + 0x40 ? v : 0;
}

void ReadPlayer(uintptr_t player, DeckState& ds) {
  static uintptr_t unitSym = 0, behSym = 0, stateSym = 0;
  static bool resolved = false, logged = false, loggedState = false;
  if (!resolved) {
    resolved = true;
    std::map<std::string, uintptr_t> s = {{"__ZTVN6rbxfrm12DjPlayerUnitE", 0},
                                          {"__ZTVN6rbxfrm20DjSyncMasterBehaviorE", 0},
                                          {"__ZTVN6rbxfrm13DjPlayerStateE", 0}};
    ResolveSymbols(&s);
    unitSym = s["__ZTVN6rbxfrm12DjPlayerUnitE"];
    behSym = s["__ZTVN6rbxfrm20DjSyncMasterBehaviorE"];
    stateSym = s["__ZTVN6rbxfrm13DjPlayerStateE"];
    if (!stateSym) Log("deck state: DjPlayerState vtable not found - playing flag disabled");
    if (!unitSym || !behSym) Log("deck state: DjPlayerUnit / DjSyncMasterBehavior vtables not found - transport fields disabled");
  }
  uintptr_t inner = Inner(player);
  if (!inner) return;
  uintptr_t unit = inner - kIfaceInDjPlayerUnit, beh = 0;
  if (!g_unitVtbl) g_unitVtbl = AddressPointOf(unitSym, unit);
  if (!g_unitVtbl || !SafeRead(unit + kUnitSyncMaster, &beh)) return;
  if (!g_behVtbl && beh) g_behVtbl = AddressPointOf(behSym, beh);
  if (!logged && g_unitVtbl && g_behVtbl) {
    logged = true;
    Log("deck state: DjPlayerUnit vtable +0x%lx, DjSyncMasterBehavior vtable +0x%lx", g_unitVtbl - unitSym, g_behVtbl - behSym);
  }
  if (!LiveObject(unit, g_unitVtbl) || !LiveObject(beh, g_behVtbl)) return;
  double sec = 0, bpm = 0;
  float ratio = 0;
  if (SafeRead(beh + kBehSeconds, &sec)) ds.positionSec = sec, ds.valid |= kDsValidPosition;
  if (SafeRead(beh + kBehBpm, &bpm)) ds.bpm = bpm, ds.valid |= kDsValidBpm;
  if (SafeRead(beh + kBehTempoRatio, &ratio)) ds.pitchPercent = double(ratio) * 100.0, ds.valid |= kDsValidPitch;
  uintptr_t ref = 0, state = 0, vt = 0;
  uint8_t playing = 0;
  if (!SafeRead(beh + kBehStateRef, &ref) || !ref || !SafeRead(ref, &state) || !state) return;
  if (!g_stateVtbl) g_stateVtbl = AddressPointOf(stateSym, state);
  if (!loggedState && g_stateVtbl) {
    loggedState = true;
    Log("deck state: DjPlayerState vtable +0x%lx", g_stateVtbl - stateSym);
  }
  // only a DjPlayerState (the type the reference holds, see kBehStateRef) is read
  if (g_stateVtbl && SafeRead(state, &vt) && vt == g_stateVtbl && SafeRead(state + kStatePlaying, &playing))
    ds.playing = playing ? 1u : 0u, ds.valid |= kDsValidPlaying;
}

void ReadContentId(int deck, DeckState& ds) {
  static void* (*getInstance)() = nullptr;
  static uintptr_t uiSym = 0;
  static bool resolved = false, logged = false;
  if (!resolved) {
    resolved = true;
    std::map<std::string, uintptr_t> s = {{"__ZN13MainComponent11getInstanceEv", 0}, {"__ZTVN6djplay8UiPlayerE", 0}};
    ResolveSymbols(&s);
    getInstance = reinterpret_cast<void* (*)()>(s["__ZN13MainComponent11getInstanceEv"]);
    uiSym = s["__ZTVN6djplay8UiPlayerE"];
    if (!getInstance || !uiSym) Log("deck state: MainComponent / UiPlayer symbols not found - contentId disabled");
  }
  if (!getInstance || !uiSym || deck > 3) return;
  uintptr_t main = uintptr_t(getInstance()), mgr = 0, ui = 0;
  if (!main || !SafeRead(main + kMainUiManager, &mgr) || !mgr || !SafeRead(mgr + kUiManagerPlayers + deck * 8, &ui) || !ui) return;
  if (!g_uiPlayerVtbl) g_uiPlayerVtbl = AddressPointOf(uiSym, ui);
  if (!logged && g_uiPlayerVtbl) {
    logged = true;
    Log("deck state: UiPlayer vtable +0x%lx", g_uiPlayerVtbl - uiSym);
  }
  uintptr_t vt = 0;
  uint32_t id = 0;
  if (g_uiPlayerVtbl && SafeRead(ui, &vt) && vt == g_uiPlayerVtbl && SafeRead(ui + kUiPlayerContentId, &id) && id)
    ds.contentId = id, ds.valid |= kDsValidContentId;  // 0 = no track: bit stays clear, as on Windows
}

// EEq_Iso_Band_t per block field, and the mixer channel per deck. Live (FLX4 via
// the replay socket, one control at a time MAX / MIN / MID): deck 1 EQ HIGH (B0 07)
// moves only band 0, MID (B0 0B) band 1, LOW (B0 0F) band 2; deck 1 fader / gain /
// EQ move channel 0 only, deck 2's channel 1 only.
constexpr int kBandHi = 0, kBandMid = 1, kBandLow = 2;

// COLOR FX knobs: not in the mixer unit but in the one RbxCfxControlBehavior the
// COLOR FX panel owns (as on Windows, kCfxPanelBehavior). Reached from MainComponent:
//   MainComponent::MainComponent(MainAppWindow*)+0x24: mov x24, x0 /
//   +0x1020: bl effectGui::RbxEffectPanel::RbxEffectPanel(DjSystem*) / +0x1028: str x21, [x24, #0x640]
//   effectGui::RbxEffectPanel::RbxEffectPanel(DjSystem*)+0xec: bl effectGui::CFXPanel::CFXPanel(DjSystem*, effectGui::RbxEffectPanel*) /
//   +0xf4: str x23, [x19, #0x168]
//   effectGui::CFXPanel::CFXPanel(DjSystem*, effectGui::RbxEffectPanel*)+0xd4: bl effectGui::RbxCfxControlBehavior::RbxCfxControlBehavior(effectGui::CFXPanel*) /
//   +0xdc: str x21, [x19, #0x168]
// and read with rekordbox's own getter (channel clamped to 0..5, a plain load):
//   effectGui::RbxCfxControlBehavior::getCfxKnobValue(int) const+0x44: add x8, x19, w1, uxtw #2 / +0x48: ldr s0, [x8, #0xe8]
// Each object's vtable is checked first (primary address point +0x10, e.g.
//   effectGui::CFXPanel::CFXPanel(DjSystem*, effectGui::RbxEffectPanel*)+0x54: str x8, [x0]).
// A layout without the COLOR FX panel has none: the bit stays clear.
constexpr uint32_t kMainEffectPanel = 0x640, kEffectPanelCfx = 0x168, kCfxPanelBehavior = 0x168;

void ReadCfx(DeckStateBlock& blk) {
  using GetKnob = float (*)(uintptr_t, int);
  static void* (*getInstance)() = nullptr;
  static GetKnob knob = nullptr;
  static uintptr_t effSym = 0, panelSym = 0, behSym = 0;
  static bool resolved = false, logged = false;
  if (!resolved) {
    resolved = true;
    std::map<std::string, uintptr_t> s = {
        {"__ZN13MainComponent11getInstanceEv", 0},
        {"__ZNK9effectGui21RbxCfxControlBehavior15getCfxKnobValueEi", 0},
        {"__ZTVN9effectGui14RbxEffectPanelE", 0},
        {"__ZTVN9effectGui8CFXPanelE", 0},
        {"__ZTVN9effectGui21RbxCfxControlBehaviorE", 0},
    };
    ResolveSymbols(&s);
    getInstance = reinterpret_cast<void* (*)()>(s["__ZN13MainComponent11getInstanceEv"]);
    knob = reinterpret_cast<GetKnob>(s["__ZNK9effectGui21RbxCfxControlBehavior15getCfxKnobValueEi"]);
    effSym = s["__ZTVN9effectGui14RbxEffectPanelE"];
    panelSym = s["__ZTVN9effectGui8CFXPanelE"];
    behSym = s["__ZTVN9effectGui21RbxCfxControlBehaviorE"];
    if (!getInstance || !knob || !effSym || !panelSym || !behSym) Log("deck state: COLOR FX symbols not found - cfx disabled");
  }
  if (!getInstance || !knob || !effSym || !panelSym || !behSym) return;
  uintptr_t main = uintptr_t(getInstance()), eff = 0, panel = 0, beh = 0;
  if (!main || !SafeRead(main + kMainEffectPanel, &eff) || !AddressPointOf(effSym, eff) ||
      !SafeRead(eff + kEffectPanelCfx, &panel) || !AddressPointOf(panelSym, panel) ||
      !SafeRead(panel + kCfxPanelBehavior, &beh) || !AddressPointOf(behSym, beh))
    return;
  if (!logged) {
    logged = true;
    Log("deck state: COLOR FX behavior found (MainComponent+0x%x+0x%x+0x%x)", kMainEffectPanel, kEffectPanelCfx, kCfxPanelBehavior);
  }
  for (int d = 0; d < kDeckStateDecks; ++d) {  // channel d = deck d, like the mixer values
    float v = knob(beh, d);
    if (v >= 0.f && v <= 1.f) blk.deck[d].cfx = v, blk.deck[d].valid |= kDsValidCfx;
  }
}

// ReadMixer calls rekordbox code (the getters), so it runs only on the main
// thread, the one rekordbox's own UI reads these getters from and that rebuilds
// the mixer: a call can never race the unit being freed (a 5 ms writer thread
// calling them could, on a device change or at quit). MixerSnapshotTick runs it
// every 10 ms and the writer copies the snapshot.
std::mutex g_mixerSnapMx;
DeckStateBlock g_mixerSnap = {};

void ReadMixer(DeckStateBlock& blk);

std::atomic<bool> g_deckStateUp{false};

// Mixer reads begin only once rekordbox's main window is up (WaitForMainWindow):
// during rekordbox's own startup the mixer is still being built and nothing
// reads the values yet. Main-queue timer: served in every run loop mode, also
// while a menu is open or a window is dragged.
void MixerSnapshotTick();
void StartMixerSnapshots() {
  if (!g_deckStateUp) return;
  static dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
  dispatch_source_set_timer(timer, dispatch_time(DISPATCH_TIME_NOW, 0), 10 * NSEC_PER_MSEC, 2 * NSEC_PER_MSEC);
  dispatch_source_set_event_handler(timer, ^{ MixerSnapshotTick(); });
  dispatch_resume(timer);
}

void MixerSnapshotTick() {
  DeckStateBlock snap = {};
  ReadMixer(snap);
  ReadCfx(snap);
  std::lock_guard<std::mutex> lk(g_mixerSnapMx);
  g_mixerSnap = snap;
}

void ReadMixer(DeckStateBlock& blk) {
  using GetCh = float (*)(uintptr_t, int);
  using GetEq = float (*)(uintptr_t, int, int);
  using GetX = float (*)(uintptr_t);
  static GetCh fader = nullptr, trim = nullptr;
  static GetEq eq = nullptr;
  static GetX xf = nullptr;
  static uintptr_t unitSym = 0, unitVtbl = 0;
  static bool resolved = false, logged = false;
  if (!resolved) {
    resolved = true;
    std::map<std::string, uintptr_t> s = {
        {"__ZThn392_NK11DjMixerUnit23getChannelFaderPositionE19EMixerChannelLine_t", 0},
        {"__ZThn392_NK11DjMixerUnit15getTrimPositionE19EMixerChannelLine_t", 0},
        {"__ZThn392_NK11DjMixerUnit13getEqPositionE19EMixerChannelLine_t14EEq_Iso_Band_t", 0},
        {"__ZThn392_NK11DjMixerUnit21getCrossFaderPositionEv", 0},
        {"__ZTV11DjMixerUnit", 0},
    };
    ResolveSymbols(&s);
    fader = reinterpret_cast<GetCh>(s["__ZThn392_NK11DjMixerUnit23getChannelFaderPositionE19EMixerChannelLine_t"]);
    trim = reinterpret_cast<GetCh>(s["__ZThn392_NK11DjMixerUnit15getTrimPositionE19EMixerChannelLine_t"]);
    eq = reinterpret_cast<GetEq>(s["__ZThn392_NK11DjMixerUnit13getEqPositionE19EMixerChannelLine_t14EEq_Iso_Band_t"]);
    xf = reinterpret_cast<GetX>(s["__ZThn392_NK11DjMixerUnit21getCrossFaderPositionEv"]);
    unitSym = s["__ZTV11DjMixerUnit"];
    if (!fader || !trim || !eq || !xf || !unitSym) Log("deck state: DjMixerUnit symbols not found - mixer fields disabled");
  }
  if (!fader || !trim || !eq || !xf || !unitSym) return;
  uintptr_t graph = 0, mixers = 0, unit = 0, vt = 0, slot = 0;
  uint32_t count = 0;
  if (!SafeRead(reinterpret_cast<uintptr_t>(Engine()) + kEngineGraph, &graph) || !graph ||
      !SafeRead(graph + kGraphMixersCount, &count) || count < 1 || count > 8 || !SafeRead(graph + kGraphMixersData, &mixers) ||
      !mixers || !SafeRead(mixers, &unit) || !unit)
    return;
  if (!unitVtbl) unitVtbl = AddressPointOf(unitSym, unit);
  uintptr_t state = unit + kMixerStateInUnit;
  // the unit is a DjMixerUnit and its IDjMixerState dispatches getEqPosition to that thunk
  if (!unitVtbl || !SafeRead(unit, &vt) || vt != unitVtbl || !SafeRead(state, &vt) ||
      !SafeRead(vt + kMixerStateSlotEq, &slot) || slot != reinterpret_cast<uintptr_t>(eq))
    return;
  if (!logged) {
    logged = true;
    Log("deck state: DjMixerUnit vtable +0x%lx, IDjMixerState slot 0x%x = getEqPosition", unitVtbl - unitSym, kMixerStateSlotEq);
  }
  uintptr_t begin = 0, end = 0;
  if (!SafeRead(unit + kUnitChannelsBegin, &begin) || !SafeRead(unit + kUnitChannelsEnd, &end) || end < begin) return;
  const int channels = int((end - begin) / 8);
  auto put = [](float v, float* out, uint32_t bit, uint32_t* valid) {
    if (v >= 0.f && v <= 1.f) *out = v, *valid |= bit;  // the getters answer -1 for a missing channel graph
  };
  for (int d = 0; d < kDeckStateDecks; ++d) {
    DeckState& ds = blk.deck[d];
    int ch = d;
    if (ch >= channels) continue;
    put(fader(state, ch), &ds.fader, kDsValidFader, &ds.valid);
    put(trim(state, ch), &ds.trim, kDsValidTrim, &ds.valid);
    put(eq(state, ch, kBandHi), &ds.eqHi, kDsValidEqHi, &ds.valid);
    put(eq(state, ch, kBandMid), &ds.eqMid, kDsValidEqMid, &ds.valid);
    put(eq(state, ch, kBandLow), &ds.eqLow, kDsValidEqLow, &ds.valid);
  }
  if (channels > 0) put(xf(state), &blk.crossfader, kDsValidCrossfader, &blk.validGlobal);
}

void PublishDeckState() {
  DeckStateBlock blk = {};
  blk.magic = kDeckStateMagic;
  blk.version = kDeckStateVersion;
  blk.deckCount = uint32_t(g_layoutDecks.load());
  uintptr_t players[kDecks] = {};
  int np = Players(players, kDecks);
  for (int d = 0; d < kDecks && d < kDeckStateDecks; ++d) {
    DeckState& ds = blk.deck[d];
    if (d < np && players[d]) ReadPlayer(players[d], ds);
    ReadContentId(d, ds);
    for (int slot = 0; slot < 4; ++slot) {
      int s = StemOfBlockSlot(slot);
      ds.stems[slot] = s >= 0 ? float(g_value[d][s]) / float(kIsoSteps) : 0.f;
    }
    ds.valid |= kDsValidStems;
  }
  {  // mixer values: the main thread's latest snapshot (MixerSnapshotTick)
    std::lock_guard<std::mutex> lk(g_mixerSnapMx);
    constexpr uint32_t kMixerBits = kDsValidFader | kDsValidTrim | kDsValidEqHi | kDsValidEqMid | kDsValidEqLow | kDsValidCfx;
    for (int d = 0; d < kDeckStateDecks; ++d) {
      const DeckState& m = g_mixerSnap.deck[d];
      DeckState& ds = blk.deck[d];
      ds.fader = m.fader, ds.trim = m.trim, ds.eqHi = m.eqHi, ds.eqMid = m.eqMid, ds.eqLow = m.eqLow, ds.cfx = m.cfx;
      ds.valid |= m.valid & kMixerBits;
    }
    blk.crossfader = g_mixerSnap.crossfader;
    blk.validGlobal |= g_mixerSnap.validGlobal & kDsValidCrossfader;
  }
  __atomic_fetch_add(&g_deckState->seq, 1, __ATOMIC_SEQ_CST);  // odd: writing
  std::atomic_thread_fence(std::memory_order_seq_cst);
  // everything except seq itself: magic + version before it, deckCount .. end after it
  static_assert(offsetof(DeckStateBlock, seq) + sizeof(int32_t) == offsetof(DeckStateBlock, deckCount), "seq sits right before deckCount");
  memcpy(g_deckState, &blk, offsetof(DeckStateBlock, seq));
  memcpy(reinterpret_cast<char*>(g_deckState) + offsetof(DeckStateBlock, deckCount),
         reinterpret_cast<const char*>(&blk) + offsetof(DeckStateBlock, deckCount),
         sizeof(DeckStateBlock) - offsetof(DeckStateBlock, deckCount));
  std::atomic_thread_fence(std::memory_order_seq_cst);
  __atomic_fetch_add(&g_deckState->seq, 1, __ATOMIC_SEQ_CST);  // even: stable
}

void StartDeckState() {
  if (!CreateDeckStateShm()) return;
  g_deckStateUp = true;  // StartMixerSnapshots (main window up) starts the mixer reads
  std::thread([] {
    Log("deck state: writer thread running");
    for (;;) {
      PublishDeckState();
      usleep(5000);
    }
  }).detach();
}

// ---------------------------------------------------------------- UI


// ---------------------------------------------------------------- in-mixer stem knobs: views
//
// One view per channel in the free column next to its knob column, added to
// rekordbox's own window content view, drawing one knob per stem in the same rows
// and style as rekordbox's TRIM/HIGH/MID/LOW knobs. Each channel's
// MixerControlComp owns the (hidden) PartIsoControlComp<deck>, which tells which
// deck the channel belongs to.

constexpr int kKnobPitch = 33, kKnobSize = 24;  // TRIM/HIGH/MID/LOW rows, knobs 24x24

@interface SMStripView : NSView
@property int deck;
@property int knobTop;  // y of the TRIM row, view coordinates (unscaled)
@property double scale;
@end

namespace {
SMStripView* g_strip[kDecks];
int g_dragStem = -1;
double g_dragStartY = 0;
int g_dragStartValue = 0;

// Stems top to bottom: 4 stems use the TRIM..LOW rows, 3 stems (no BASS) the HIGH..LOW rows.
int StripStems(int* out) {
  bool four = FourStems();
  int n = 0;
  for (int s = 0; s < kStems; ++s)
    if (four || g_partId[s] != 3) out[n++] = s;
  return n;
}

NSPoint KnobCenter(SMStripView* v, int i, int n) {
  int row = i + (4 - n);
  return NSMakePoint(v.bounds.size.width / 2, (v.knobTop + row * kKnobPitch + kKnobSize / 2.0) * v.scale);
}

int StripStemAt(SMStripView* v, double y) {
  int cols[kStems];
  int n = StripStems(cols);
  int best = cols[0];
  double bestDist = 1e9;
  for (int i = 0; i < n; ++i) {
    double dist = std::abs(KnobCenter(v, i, n).y - y);
    if (dist < bestDist) {
      bestDist = dist;
      best = cols[i];
    }
  }
  return best;
}

NSPoint OnCircle(NSPoint c, double r, double deg) {  // 0 = up, clockwise (flipped view)
  double a = deg * M_PI / 180;
  return NSMakePoint(c.x + r * std::sin(a), c.y - r * std::cos(a));
}

void StrokeArc(NSPoint c, double r, double from, double to, NSColor* col, double width) {
  NSBezierPath* path = [NSBezierPath bezierPath];
  path.lineWidth = width;
  int steps = std::max(2, int((to - from) / 3));
  for (int i = 0; i <= steps; ++i) {
    NSPoint p = OnCircle(c, r, from + (to - from) * i / steps);
    if (i == 0)
      [path moveToPoint:p];
    else
      [path lineToPoint:p];
  }
  [col setStroke];
  [path stroke];
}

NSColor* Grey(int v) { return [NSColor colorWithSRGBRed:v / 255.0 green:v / 255.0 blue:v / 255.0 alpha:1]; }
}  // namespace

@implementation SMStripView
- (BOOL)isFlipped {
  return YES;
}
- (BOOL)acceptsFirstMouse:(NSEvent*)e {
  return YES;
}
- (void)drawRect:(NSRect)dirty {
  [Grey(30) setFill];  // rekordbox mixer background
  NSRectFill(self.bounds);
  double s = self.scale, radius = 9.5 * s;
  NSColor* value = [NSColor colorWithSRGBRed:30 / 255.0 green:136 / 255.0 blue:229 / 255.0 alpha:1];
  NSFont* font = [NSFont fontWithName:@"Arial-BoldMT" size:10.0 / 1.117 * s] ?: [NSFont boldSystemFontOfSize:9 * s];
  NSMutableParagraphStyle* center = [NSMutableParagraphStyle new];
  center.alignment = NSTextAlignmentCenter;
  int cols[kStems];
  int n = StripStems(cols);
  for (int i = 0; i < n; ++i) {
    int st = cols[i];
    NSPoint c = KnobCenter(self, i, n);
    int v = g_value[self.deck][st];
    bool kill = v == 0;
    StrokeArc(c, radius, -150, 150, Grey(62), 2.2 * s);  // 300 degree ring, open at the bottom
    double angle = -150.0 + 300.0 * v / kIsoSteps, unity = -150.0 + 300.0 * kIsoUnity / kIsoSteps;
    if (std::abs(angle - unity) > 0.5) StrokeArc(c, radius, std::min(angle, unity), std::max(angle, unity), value, 2.2 * s);
    NSBezierPath* pointer = [NSBezierPath bezierPath];  // small bar at the rim
    pointer.lineWidth = 2.2 * s;
    [pointer moveToPoint:OnCircle(c, radius + 1.5 * s, angle)];
    [pointer lineToPoint:OnCircle(c, radius - 5 * s, angle)];
    [(kill ? Grey(110) : Grey(235)) setStroke];
    [pointer stroke];
    NSRect label = NSMakeRect(-6, c.y + 8 * s, self.bounds.size.width + 12, 11 * s);
    [@(kStemNames[st]) drawInRect:label
                   withAttributes:@{
                     NSFontAttributeName : font,
                     NSForegroundColorAttributeName : kill ? Grey(110) : Grey(255),
                     NSParagraphStyleAttributeName : center
                   }];
  }
}
- (double)yOf:(NSEvent*)e {
  return [self convertPoint:e.locationInWindow fromView:nil].y;
}
- (void)mouseDown:(NSEvent*)e {  // drag up/down like rekordbox knobs; double-click = 0 dB
  int st = StripStemAt(self, [self yOf:e]);
  if (e.clickCount == 2) {
    SetStemValue(self.deck, st, kIsoUnity);
    return;
  }
  g_dragStem = st;
  g_dragStartY = [self yOf:e];
  g_dragStartValue = g_value[self.deck][st];
}
- (void)mouseDragged:(NSEvent*)e {
  if (g_dragStem < 0) return;
  double dy = g_dragStartY - [self yOf:e];
  SetStemValue(self.deck, g_dragStem, std::clamp(g_dragStartValue + int(dy * kIsoSteps / (150 * self.scale)), 0, kIsoSteps));
}
- (void)mouseUp:(NSEvent*)e {
  g_dragStem = -1;
}
- (void)rightMouseDown:(NSEvent*)e {  // kill toggle
  ToggleStem(self.deck, StripStemAt(self, [self yOf:e]));
}
- (void)scrollWheel:(NSEvent*)e {
  if (e.scrollingDeltaY == 0) return;
  int st = StripStemAt(self, [self yOf:e]);
  SetStemValue(self.deck, st, std::clamp(g_value[self.deck][st] + (e.scrollingDeltaY > 0 ? 8 : -8), 0, kIsoSteps));
}
@end

namespace {

// Position of `comp` relative to the top-level component (whose own bounds are screen coordinates).
bool PosInTop(uintptr_t comp, int* x, int* y) {
  *x = *y = 0;
  for (int depth = 0; comp && depth < 64; ++depth) {
    uintptr_t parent = 0;
    int b[2];
    if (!SafeRead(comp + kCompParent, &parent) || !SafeRead(comp + kCompBounds, &b)) return false;
    if (!parent) return true;
    *x += b[0];
    *y += b[1];
    comp = parent;
  }
  return false;
}

bool NamePrefixIndex(uintptr_t comp, const char* prefix, int* idx) {
  std::string n = NameOf(comp);
  size_t k = strlen(prefix);
  if (n.size() != k + 1 || n.compare(0, k, prefix) != 0 || n[k] < '0' || n[k] > '9') return false;
  *idx = n[k] - '0';
  return true;
}

void HideStrips() {
  for (SMStripView* v : g_strip) v.hidden = YES;
}

void UpdateStrips() {
  uintptr_t panel = g_mixerPanel;
  // The window that shows the mixer: tooltips and popups are JUCE windows too,
  // and moving the knob views into one of them blanks the columns until it closes.
  uintptr_t root = panel, parent = 0;
  for (int depth = 0; depth < 64 && SafeRead(root + kCompParent, &parent) && parent; ++depth) root = parent;
  NSWindow* win = nil;
  for (NSWindow* w in NSApp.windows)
    if (w.visible && root && TopComponentOf(w) == root) win = w;
  if (!g_layoutWide || !panel || !win || !g_isShowing(reinterpret_cast<void*>(panel))) return HideStrips();
  uintptr_t top = TopComponentOf(win);
  int topB[4], box[4], px, py;
  if (!SafeRead(top + kCompBounds, &topB) || topB[2] <= 0 || !SafeRead(panel + kMixerBox, &box) || box[2] <= 0 ||
      !PosInTop(panel, &px, &py))
    return HideStrips();
  NSView* content = win.contentView;
  double scale = content.bounds.size.width / topB[2];
  bool shown[kDecks] = {};
  uintptr_t kids = 0;
  int nk = 0;
  SafeRead(panel + kCompChildren, &kids);
  SafeRead(panel + kCompChildCount, &nk);
  for (int i = 0; kids && i < nk && i < 500; ++i) {
    uintptr_t chan = 0, sub = 0;
    int nsub = 0, cb[4];
    uint32_t flags = 0;
    if (!SafeRead(kids + i * 8, &chan) || !chan || !SafeRead(chan + kCompFlags, &flags) || !(flags & 2) ||
        !SafeRead(chan + kCompBounds, &cb) || !SafeRead(chan + kCompChildren, &sub) || !SafeRead(chan + kCompChildCount, &nsub))
      continue;
    int d = -1;
    for (int j = 0; sub && j < nsub && j < 64 && d < 0; ++j) {
      uintptr_t c = 0;
      if (SafeRead(sub + j * 8, &c) && c && !NamePrefixIndex(c, "PartIsoControlComp", &d)) d = -1;
    }
    if (d < 0 || d >= kDecks || shown[d]) continue;
    bool left = cb[0] + cb[2] / 2 < box[0] + box[2] / 2;
    int x = left ? box[0] - kStemColumnW : box[0] + box[2];
    NSRect r = NSMakeRect((px + x) * scale, (py + box[1]) * scale, kStemColumnW * scale, box[3] * scale);
    if (!content.isFlipped) r.origin.y = content.bounds.size.height - r.origin.y - r.size.height;
    if (!g_strip[d]) {
      g_strip[d] = [[SMStripView alloc] initWithFrame:r];
      g_strip[d].deck = d;
    }
    SMStripView* v = g_strip[d];
    if (v.superview != content) [content addSubview:v positioned:NSWindowAbove relativeTo:nil];
    v.frame = r;
    v.knobTop = cb[1] - box[1];
    v.scale = scale;
    v.hidden = NO;
    v.needsDisplay = YES;
    shown[d] = true;
  }
  for (int d = 0; d < kDecks; ++d)
    if (!shown[d] && g_strip[d]) g_strip[d].hidden = YES;
}

}  // namespace

@interface SMPanel : NSObject
@end

namespace {
NSPanel* g_panel = nil;
NSSlider* g_slider[kDecks][kStems];
NSTextField* g_label[kDecks][kStems];
NSButton* g_stemButton[kDecks][kStems];
NSButton* g_learnButton[kDecks];
NSTextField* g_midiStatus = nil;
NSArray<NSView*>* g_deckViews[kDecks];
int g_shownDecks = 0;
SMPanel* g_target = nil;
const uint32_t kStemColor[kStems] = {0x4fc3f7, 0xb39ddb, 0x81c784, 0xffb74d};

NSString* FormatValue(int pos) {
  float g = g_gainTable[pos];
  return g <= 0.0001f ? @"-inf" : [NSString stringWithFormat:@"%+.1f dB", 20.0 * std::log10(g)];
}

NSColor* Rgb(uint32_t c) {
  return [NSColor colorWithSRGBRed:((c >> 16) & 255) / 255.0 green:((c >> 8) & 255) / 255.0 blue:(c & 255) / 255.0 alpha:1];
}

void SyncUi(int d) {
  if (g_strip[d]) g_strip[d].needsDisplay = YES;
  if (!g_panel) return;
  for (int s = 0; s < kStems; ++s) {
    int v = g_value[d][s];
    g_slider[d][s].intValue = v;
    g_label[d][s].stringValue = FormatValue(v);
    g_stemButton[d][s].attributedTitle = [[NSAttributedString alloc]
        initWithString:@(kStemNames[s])
            attributes:@{NSForegroundColorAttributeName : v == 0 ? NSColor.grayColor : Rgb(kStemColor[s]),
                         NSFontAttributeName : [NSFont boldSystemFontOfSize:11]}];
  }
}
void UpdateLearnUi() {
  if (!g_panel) return;
  g_midiStatus.stringValue = @(LearnStatus().c_str());
  for (int d = 0; d < kDecks; ++d)
    g_learnButton[d].attributedTitle = [[NSAttributedString alloc]
        initWithString:@"MIDI LEARN"
            attributes:@{NSForegroundColorAttributeName : g_learnDeck == d ? Rgb(0xc8781e) : NSColor.labelColor,
                         NSFontAttributeName : [NSFont boldSystemFontOfSize:11]}];
}
}  // namespace

@implementation SMPanel
- (void)slid:(NSSlider*)sl {
  int d = int(sl.tag) / kStems, s = int(sl.tag) % kStems;
  if (g_value[d][s] == sl.intValue) return;
  g_value[d][s] = sl.intValue;
  ApplyStem(d, s);
  SyncUi(d);
}
- (void)kill:(NSButton*)b {  // stem name: toggle kill
  ToggleStem(int(b.tag) / kStems, int(b.tag) % kStems);
}
- (void)learn:(NSButton*)b {
  StartLearn(int(b.tag));
}
- (void)reset:(NSButton*)b {
  int d = int(b.tag);
  for (int s = 0; s < kStems; ++s) g_value[d][s] = kIsoUnity;
  ApplyDeck(d);
  SyncUi(d);
}
@end

namespace {

constexpr int kColW = 54, kSliderH = 190, kDeckGap = 18, kMargin = 14;
constexpr int kDeckW = kStems * kColW;
constexpr int kPanelH = kMargin + 22 + 6 + 22 + 4 + kSliderH + 4 + 18 + 6 + 24 + 8 + 18 + kMargin;

NSTextField* Label(NSString* text, NSRect r, bool bold) {
  NSTextField* t = [NSTextField labelWithString:text];
  t.frame = r;
  t.alignment = NSTextAlignmentCenter;
  t.font = bold ? [NSFont boldSystemFontOfSize:12] : [NSFont systemFontOfSize:11];
  return t;
}

NSButton* Button(NSString* title, NSRect r, SEL action, NSInteger tag) {
  NSButton* b = [NSButton buttonWithTitle:title target:g_target action:action];
  b.frame = r;
  b.tag = tag;
  b.bezelStyle = NSBezelStyleSmallSquare;
  b.font = [NSFont boldSystemFontOfSize:11];
  return b;
}

// Decks in the current rekordbox layout (djplay::PlayerLayout::getLayout, the
// "DjLayout" bits: 0x2 = 2 decks, 0x4 = 4 decks); 4 when unknown.
int LayoutDeckCount() {
  static HolderGetFn get = nullptr;
  static uintptr_t holder = 0;
  static int (*getLayout)(const void*) = nullptr;
  static bool resolved = false;
  if (!resolved) {
    resolved = true;
    std::map<std::string, uintptr_t> s = {
        {"__ZN4juce15SingletonHolderIN6djplay12PlayerLayoutENS_15CriticalSectionELb0EE3getEv", 0},
        {"__ZN6djplay12PlayerLayout15singletonHolderE", 0},
        {"__ZNK6djplay12PlayerLayout9getLayoutEv", 0},
    };
    bool all = ResolveSymbols(&s);
    for (auto& [name, addr] : s) all &= addr != 0;
    if (all) {
      get = reinterpret_cast<HolderGetFn>(s["__ZN4juce15SingletonHolderIN6djplay12PlayerLayoutENS_15CriticalSectionELb0EE3getEv"]);
      holder = s["__ZN6djplay12PlayerLayout15singletonHolderE"];
      getLayout = reinterpret_cast<int (*)(const void*)>(s["__ZNK6djplay12PlayerLayout9getLayoutEv"]);
    } else {
      Log("PlayerLayout symbols not found - the panel always shows 4 decks");
    }
  }
  void* layout = get ? get(reinterpret_cast<void*>(holder)) : nullptr;
  int bits = layout ? getLayout(layout) : 0;
  return bits & 0x4 ? 4 : bits & 0x2 ? 2 : kDecks;
}

// Shows the first n deck columns and sizes the panel to fit them.
void SetShownDecks(int n) {
  g_layoutDecks = n;
  if (n == g_shownDecks) return;
  g_shownDecks = n;
  for (int d = 0; d < kDecks; ++d)
    for (NSView* view in g_deckViews[d]) view.hidden = d >= n;
  int w = kMargin * 2 + n * kDeckW + (n - 1) * kDeckGap;
  NSRect f = g_panel.frame;
  NSRect content = [g_panel contentRectForFrameRect:f];
  content.size.width = w;
  NSRect nf = [g_panel frameRectForContentRect:content];
  nf.origin.y = f.origin.y + f.size.height - nf.size.height;  // keep the top edge
  [g_panel setFrame:nf display:YES];
  g_midiStatus.frame = NSMakeRect(kMargin, kMargin, w - 2 * kMargin, 18);
  Log("layout has %d decks", n);
}

void CreatePanel() {
  g_target = [SMPanel new];
  int w = kMargin * 2 + kDecks * kDeckW + (kDecks - 1) * kDeckGap;
  g_panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(200, 200, w, kPanelH)
                                       styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                 NSWindowStyleMaskUtilityWindow | NSWindowStyleMaskNonactivatingPanel
                                         backing:NSBackingStoreBuffered
                                           defer:NO];
  g_panel.title = @"Stem Mixer  (⌃⌥S)";
  g_panelWindow = g_panel;
  g_panel.floatingPanel = YES;
  g_panel.hidesOnDeactivate = YES;
  g_panel.releasedWhenClosed = NO;
  g_panel.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
  [g_panel setFrameAutosaveName:@"StemMixerPanel"];  // remembers where the user put it
  NSView* v = g_panel.contentView;
  for (int d = 0; d < kDecks; ++d) {
    NSUInteger firstView = v.subviews.count;
    int dx = kMargin + d * (kDeckW + kDeckGap);
    int y = kPanelH - kMargin - 22;  // AppKit y grows upwards
    [v addSubview:Label([NSString stringWithFormat:@"DECK %d", d + 1], NSMakeRect(dx, y, kDeckW, 20), true)];
    for (int s = 0; s < kStems; ++s) {
      int sx = dx + s * kColW, tag = d * kStems + s;
      int by = y - 6 - 22;
      g_stemButton[d][s] = Button(@(kStemNames[s]), NSMakeRect(sx + 2, by, kColW - 4, 22), @selector(kill:), tag);
      [v addSubview:g_stemButton[d][s]];
      int sy = by - 4 - kSliderH;
      NSSlider* sl = [NSSlider sliderWithValue:kIsoUnity minValue:0 maxValue:kIsoSteps target:g_target action:@selector(slid:)];
      sl.vertical = YES;
      sl.frame = NSMakeRect(sx + (kColW - 24) / 2, sy, 24, kSliderH);
      sl.tag = tag;
      sl.continuous = YES;
      g_slider[d][s] = sl;
      [v addSubview:sl];
      g_label[d][s] = Label(@"", NSMakeRect(sx, sy - 4 - 18, kColW, 18), false);
      [v addSubview:g_label[d][s]];
    }
    int by = kMargin + 18 + 8, half = kDeckW / 2;
    [v addSubview:Button(@"RESET", NSMakeRect(dx + 2, by, half - 4, 24), @selector(reset:), d)];
    g_learnButton[d] = Button(@"MIDI LEARN", NSMakeRect(dx + half + 2, by, kDeckW - half - 4, 24), @selector(learn:), d);
    [v addSubview:g_learnButton[d]];
    g_deckViews[d] = [v.subviews subarrayWithRange:NSMakeRange(firstView, v.subviews.count - firstView)];
    SyncUi(d);
  }
  g_midiStatus = Label(@"", NSMakeRect(kMargin, kMargin, w - 2 * kMargin, 18), false);
  g_midiStatus.alignment = NSTextAlignmentLeft;
  g_midiStatus.lineBreakMode = NSLineBreakByTruncatingTail;
  [v addSubview:g_midiStatus];
  UpdateLearnUi();
  SetShownDecks(LayoutDeckCount());

  [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
                                        handler:^NSEvent*(NSEvent* e) {
                                          NSEventModifierFlags m = e.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask;
                                          if (m != (NSEventModifierFlagControl | NSEventModifierFlagOption)) return e;
                                          if ([e.charactersIgnoringModifiers.lowercaseString isEqualToString:@"d"]) {
                                            DumpComponentTree();
                                            return nil;
                                          }
                                          if (![e.charactersIgnoringModifiers.lowercaseString isEqualToString:@"s"]) return e;
                                          if (g_panel.visible)
                                            [g_panel orderOut:nil];
                                          else
                                            [g_panel orderFront:nil];
                                          return nil;
                                        }];
  [NSTimer scheduledTimerWithTimeInterval:0.25
                                  repeats:YES
                                    block:^(NSTimer*) {
                                      static unsigned ticks = 0;
                                      PollLearn();
                                      UpdateStrips();  // follows layout / 4-stem changes
                                      SetShownDecks(LayoutDeckCount());
                                      static int stems = 0;  // logged on change, for tools/stem_check.py
                                      if (g_settingsInstance && (FourStems() ? 4 : 3) != stems)
                                        Log("stem mode: %d stems", stems = FourStems() ? 4 : 3);
                                      if (++ticks % 4 == 0) ReapplyLevels();  // about once a second
                                    }];
  [NSTimer scheduledTimerWithTimeInterval:0.05 repeats:YES block:^(NSTimer*) { UpdatePadLeds(); }];
  if (IniInt("Window", "ShowPanel", 0)) [g_panel orderFront:nil];
  Log("panel ready (Ctrl+Option+S)");
}

// Waits for rekordbox's main window (skips the splash screen by size), then builds the panel.
void WaitForMainWindow() {
  for (NSWindow* w in NSApp.windows)
    if (w.visible && w.frame.size.width > 800 && w.frame.size.height > 500 && Engine()) {
      Log("rekordbox main window up, %d deck players", [] {
        uintptr_t p[16];
        return Players(p, 16);
      }());
      StartQuietImports();
      StartWatchFolders();
      StartRequestSocket();
      CreatePanel();
      StartMixerSnapshots();
      return;
    }
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), dispatch_get_main_queue(), ^{ WaitForMainWindow(); });
}


void StemMixerInit() {
  if (strcmp(getprogname(), "rekordbox") != 0) return;
  NSString* home = NSHomeDirectory();
  const char* logEnv = getenv("STEMMIXER_LOG");  // for test runs from a sandboxed shell
  strlcpy(g_logPath, logEnv ? logEnv : [home stringByAppendingPathComponent:@"Library/Logs/StemMixer.log"].UTF8String,
          sizeof(g_logPath));
  strlcpy(g_iniPath, [home stringByAppendingPathComponent:@"Library/Application Support/StemMixer/StemMixer.ini"].UTF8String,
          sizeof(g_iniPath));
  for (int s = 0; s < kStems; ++s) g_partId[s] = IniInt("Parts", kStemNames[s], g_partId[s]);
  for (int d = 0; d < kDecks; ++d)
    for (int s = 0; s < kStems; ++s) g_value[d][s] = kIsoUnity, g_sent[d][s] = -1;
  Log("StemMixer loaded, parts %s=%d %s=%d %s=%d %s=%d", kStemNames[0], g_partId[0], kStemNames[1], g_partId[1], kStemNames[2], g_partId[2], kStemNames[3], g_partId[3]);
  if (!InstallHooks()) return;
  Log("hooks installed");
  LoadMidiIni();
  if (!InstallMidiHook())
    Log("CoreMIDI hook failed - MIDI pad + jog control disabled");
  else
    StartMidiReplay();
  if (!InstallLayoutPatch()) Log("mixer layout patch not installed - in-mixer stem knobs disabled");
  InstallUpdateBlock();
  InstallEchoMs();
  InstallBrowseGuard();
  StartDeckState();
  dispatch_async(dispatch_get_main_queue(), ^{ WaitForMainWindow(); });
}

// Runs when the library loads. A global object (not __attribute__((constructor)))
// so that it runs after every other global in this file has been constructed.
struct Init {
  Init() { StemMixerInit(); }
} g_init;

}  // namespace
