# Static verification of the offset tables (src/offsets/rb_<version>.h) against
# the exe of each build. Exit 0 = all green. Run from repo root:
#   py tools/check_offsets.py                  # every table that has an exe
#   py tools/check_offsets.py --table 7.2.19   # one table (exe: .env RB_EXE_7_2_19)
# Exes: tools/offtables.py (RB_EXE_<version>; the newest table falls back to RB_EXE).
# First run per exe builds its xref cache (minutes). kAbsent values print ABSENT.
import argparse, os, re, struct, subprocess, sys
sys.path.insert(0, 'tools')
import offtables

ap = argparse.ArgumentParser()
ap.add_argument('--table')
args = ap.parse_args()
if not args.table:  # driver: one child process per table (rb.py loads one exe per process)
    bad = 0
    for v in offtables.versions():
        exe = offtables.exe(v)
        if not exe or not os.path.exists(exe):
            print('SKIP table %s: no exe (set RB_EXE_%s in .env)' % (v, v.replace('.', '_')))
            bad += 1
            continue
        print('==== table %s against %s' % (v, exe), flush=True)
        r = subprocess.run([sys.executable, __file__, '--table', v], env=dict(os.environ, RB_EXE=exe))
        bad += r.returncode != 0
    print('tables failed or skipped:', bad)
    sys.exit(1 if bad else 0)

os.environ['RB_EXE'] = offtables.exe(args.table)  # before rb is imported
import pefile
from rb import img, pe, BASE, TS, TE, func_of, xrefs, vt_owner, u32, u64

def sect(name):
    s = next((s for s in pe.sections if s.Name.rstrip(b'\0') == name), None)
    return (s.VirtualAddress, s.VirtualAddress + s.Misc_VirtualSize) if s else None
RDATA, DATA, RDATA2 = sect(b'.rdata'), sect(b'.data'), sect(b'_RDATA')
def inside(rva, *secs): return any(s and s[0] <= rva < s[1] for s in secs)

raw = offtables.source(args.table)
src = re.sub(r'//[^\n]*', '', raw)
ABSENT = offtables.absent(raw)
def num_of(v): return int(v, 16) if v.lower().startswith('0x') else int(v)
rv = {m.group(1): int(m.group(2), 16) for m in re.finditer(r'\b(kRva\w+)\s*=\s*0x([0-9a-fA-F]+)', src)}
num = {m.group(1): num_of(m.group(2)) for m in re.finditer(r'\b(k\w+)\s*=\s*(0x[0-9a-fA-F]+|\d+)\b', src)}
arrs = {m.group(1): bytes(int(x, 16) for x in re.findall(r'0x([0-9a-fA-F]{2})', m.group(2)))
        for m in re.finditer(r'constexpr uint8_t (k\w+)\[\]\s*=\s*\{([^}]*)\}', src)}

fails = 0
def check(ok, name, info='', uses=()):
    global fails
    gone = [u for u in uses if u in ABSENT]
    if gone:
        print('ABSENT ' + name + '  [' + ', '.join(gone) + ' = kAbsent]')
        return
    fails += not ok
    print(('PASS ' if ok else 'FAIL ') + name + ('  [' + info + ']' if info else ''))
def h(x): return '?' if x is None else hex(x)
def bytes_at(rva, b): return rva is not None and img[rva:rva + len(b)] == b

# 1) byte patterns pinned at their RVA (the same memcmp the DLL does at runtime)
for a, r in (('kSetPartIsoBytes', 'kRvaSetPartIso'), ('kSetPartIsoBytes', 'kRvaSetPartMute'),
             ('kZoomStemGateBytes', 'kRvaZoomStemGate'), ('kZoomPartReadBytes', 'kRvaZoomPartRead'),
             ('kCreateDeckPlayerPrologue', 'kRvaCreateDeckPlayer'), ('kFxBeatDownBytes', 'kRvaFxBeatDown')):
    check(bytes_at(rv.get(r), arrs[a]), '%s @ %s = %s' % (a, r, h(rv.get(r))))
gap = b'\xb9' + struct.pack('<I', num['kMixerGap2Deck'])  # mov ecx, imm32
check(bytes_at(rv.get('kRvaMixerGapImm'), gap),
      'kRvaMixerGapImm = %s is mov ecx,%#x' % (h(rv.get('kRvaMixerGapImm')), num['kMixerGap2Deck']))
gate = rv['kRvaZoomStemGate']  # cmp dword [rdi+0Ch],0 (4 B) / je rel32 (6 B)
check(gate + 10 + struct.unpack_from('<i', img, gate + 6)[0] == rv['kRvaZoomFullMixPath'],
      'kRvaZoomFullMixPath == je target of the stem gate')

# 2) every kRva* has the right shape
BEAT_CALLS = ('kRvaFxBeatDownCallMultiClick', 'kRvaFxBeatDownCallMulti', 'kRvaFxBeatDownCallSingleClick',
              'kRvaFxBeatDownCallSingle')
MIDFUNC = {'kRvaZoomStemGate', 'kRvaZoomPartRead', 'kRvaZoomFullMixPath', 'kRvaMixerGapImm', 'kRvaUpdaterAutoCall',
           *BEAT_CALLS}
GLOBALS = {'kRvaSettingsInstance', 'kRvaMainDb'}
OWN_SECTION = {'kRvaIatMidiInOpen', 'kRvaIatMidiOutOpen', 'kRvaIatMidiOutShortMsg', 'kRvaIatMidiOutClose',
               'kRvaIsoGainTable'}  # checked in 4) and 5)
# expected substring of the complete-object class in the vtable's COL
OWNER = {'kRvaStreamingSenderVtbl': 'DjPlayerStreamingEventSender', 'kRvaPlayerIfaceVtbl': 'DjPlayerUnit',
         'kRvaMixerPanelVtbl': 'MixerControlPanel', 'kRvaWaveDataZoomVtbl': 'WaveDataZoom',
         'kRvaWaveWidgetCompVtbl': 'WidgetWaveView', 'kRvaCfxPanelVtbl': 'CFXPanel',
         'kRvaCfxControlBehaviorVtbl': 'RbxCfxControlBehavior'}
COL_OFFSET = {'kRvaWaveWidgetCompVtbl': num['kWaveWidgetComp']}  # sub-object offset the cpp relies on

def func_start(rva):
    f = func_of(rva)
    if f: return f[0] == rva
    return TS <= rva < TE and img[rva - 1] in (0xcc, 0xc3, 0x90)  # leaf without .pdata: padding before it

for name, rva in sorted(rv.items()):
    if name in OWN_SECTION: continue
    label = '%s = %s' % (name, hex(rva))
    if name in MIDFUNC:
        check(TS <= rva < TE, label, 'inside .text (mid-function patch site)')
    elif name in GLOBALS:
        n = len(xrefs(rva))
        check(inside(rva, DATA) and n > 0, label, '.data global, %d RIP refs' % n)
    elif name.endswith('Vtbl'):
        o = vt_owner(rva)
        col = u64(rva - 8) - BASE
        off = u32(col + 4) if 0 < col < len(img) - 8 else None
        ok = (inside(rva, RDATA) and o is not None and o[0] == rva and TS <= u64(rva) - BASE < TE
              and OWNER.get(name, '') in o[2] and COL_OFFSET.get(name, off) == off)
        check(ok, label, 'owner %s, COL offset %s' % (o and o[2], h(off)))
    else:
        f = func_of(rva)
        check(func_start(rva), label,
              'function start' + ('' if not f or f[0] == rva else ', but inside %x-%x' % f))

# 3) the vtable slots the DLL patches must hold what it expects (PatchVtableSlot / InstallLayoutPatch)
for vt, sl, fn in (('kRvaPlayerIfaceVtbl', 'kSlotSetPartIso', 'kRvaSetPartIso'),
                   ('kRvaPlayerIfaceVtbl', 'kSlotSetPartMute', 'kRvaSetPartMute'),
                   ('kRvaMixerPanelVtbl', 'kSlotResized', 'kRvaMixerPanelResized')):
    got = u64(rv[vt] + 8 * num[sl]) - BASE
    check(got == rv[fn], '%s[%s=%d] == %s' % (vt, sl, num[sl], fn), 'slot holds %s' % h(got))
# the iso/mute forwarders are "mov rcx, [rcx + kIfaceCore]": the constant must equal the pattern's disp32
disp = struct.unpack_from('<I', arrs['kSetPartIsoBytes'], 3)[0]
check(disp == num['kIfaceCore'], 'kIfaceCore == disp32 of kSetPartIsoBytes', '%#x vs %#x' % (num['kIfaceCore'], disp))

# 4) IAT slot == the real import thunk of winmm!midiInOpen
pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_IMPORT']])
want = next((t.address - BASE for e in getattr(pe, 'DIRECTORY_ENTRY_IMPORT', [])
             if e.dll.lower() == b'winmm.dll' for t in e.imports if t.name == b'midiInOpen'), None)
check(want is not None and rv.get('kRvaIatMidiInOpen') == want,
      'kRvaIatMidiInOpen = %s == import thunk %s' % (h(rv.get('kRvaIatMidiInOpen')), h(want)))
for const, fn in (('kRvaIatMidiOutOpen', b'midiOutOpen'), ('kRvaIatMidiOutShortMsg', b'midiOutShortMsg'),
                  ('kRvaIatMidiOutClose', b'midiOutClose')):
    want = next((t.address - BASE for e in getattr(pe, 'DIRECTORY_ENTRY_IMPORT', [])
                 if e.dll.lower() == b'winmm.dll' for t in e.imports if t.name == fn), None)
    check(want is not None and rv.get(const) == want, '%s = %s == import thunk %s' % (const, h(rv.get(const)), h(want)), uses=(const,))

# 5) ISO gain table: float[256], t[0]=0, t[128]=1, t[255]~1.995, monotone
gt = rv.get('kRvaIsoGainTable')
def gain_sig(t):  # t[1] > 0 pins the exact start (zero padding before the table also "matches" otherwise)
    return t[0] == 0.0 and t[1] > 0 and t[128] == 1.0 and 1.98 < t[255] < 2.01 and all(b >= a for a, b in zip(t, t[1:]))
if gt and inside(gt, RDATA, RDATA2, DATA) and gain_sig(struct.unpack_from('<256f', img, gt)):
    check(True, 'kRvaIsoGainTable = %s' % hex(gt), 'static float[256] signature')
elif gt and inside(gt, DATA):
    n = len(xrefs(gt))  # runtime-initialized: file bytes are zeros; Task 5.3 verifies the live content
    check(n > 0, 'kRvaIsoGainTable = %s' % hex(gt), '.data, runtime-initialized, %d RIP refs - LIVE CHECK 5.3' % n)
else:
    check(False, 'kRvaIsoGainTable = %s' % h(gt), 'no signature, not a referenced .data table')

# 6) update manager: the auto-check site is "call <launcher>" with "-ua" loaded just before
#    it, and the launcher uses the global String built from UTF-16 "Upmgr rekordbox.exe"
import capstone
_md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
def rip_leas(start, n):
    out = []
    for i in _md.disasm(bytes(img[start:start + n]), start):
        m = re.search(r'\[rip \+ (0x[0-9a-f]+)\]', i.op_str)
        if i.mnemonic == 'lea' and m: out.append((i.address, i.op_str.split(',')[0], i.address + i.size + int(m.group(1), 16)))
    return out
site, launch = rv.get('kRvaUpdaterAutoCall'), rv.get('kRvaUpdaterLaunch')
if site is not None and launch is not None:
    call_ok = img[site] == 0xe8 and site + 5 + struct.unpack_from('<i', img, site + 1)[0] == launch
    ua = [t for a, r, t in rip_leas(site - 0x20, 0x20) if r == 'rdx' and img[t:t + 4] == b'-ua\0']
    check(call_ok and bool(ua), 'kRvaUpdaterAutoCall = %s' % hex(site), 'call launcher %s, "-ua" at %s' % (call_ok, ua and hex(ua[0])),
          uses=('kRvaUpdaterAutoCall', 'kRvaUpdaterLaunch'))
    want = 'Upmgr rekordbox.exe'.encode('utf-16le') + b'\0\0'
    named = False
    for _, _, g in rip_leas(launch, 0x40):
        for r in xrefs(g):
            f = func_of(r)
            if f and any(img[t:t + len(want)] == want for _, reg, t in rip_leas(f[0], f[1] - f[0]) if reg == 'rdx'):
                named = True
    check(named, 'kRvaUpdaterLaunch = %s uses "Upmgr rekordbox.exe"' % hex(launch), 'global String set from the UTF-16 name',
          uses=('kRvaUpdaterLaunch',))
else:
    check(False, 'kRvaUpdaterAutoCall/kRvaUpdaterLaunch', 'missing', uses=('kRvaUpdaterAutoCall', 'kRvaUpdaterLaunch'))

# 6b) the 1 ms echo patches these calls: each must be call kRvaFxBeatDown (InstallEchoMs)
for n in BEAT_CALLS:
    site, fn = rv.get(n), rv.get('kRvaFxBeatDown')
    ok = site is not None and fn is not None and img[site] == 0xe8 and site + 5 + struct.unpack_from('<i', img, site + 1)[0] == fn
    check(ok, '%s = %s' % (n, h(site)), 'call kRvaFxBeatDown %s' % h(fn), uses=(n, 'kRvaFxBeatDown'))

# 7) build identity the DLL selects this table by (SelectTable in stemmixer.cpp)
check(pe.FILE_HEADER.TimeDateStamp == num.get('kBuildStamp'), 'kBuildStamp = %s' % h(num.get('kBuildStamp')),
      'exe TimeDateStamp %#x' % pe.FILE_HEADER.TimeDateStamp)
check(pe.OPTIONAL_HEADER.SizeOfImage == num.get('kImageSize'), 'kImageSize = %s' % h(num.get('kImageSize')),
      'exe SizeOfImage %#x' % pe.OPTIONAL_HEADER.SizeOfImage)
for n in sorted(ABSENT):
    print('ABSENT ' + n)
print('table %s: checks failed: %d, absent: %d' % (args.table, fails, len(ABSENT)))
sys.exit(1 if fails else 0)
