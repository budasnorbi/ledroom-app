# Guided memory recorder: finds which heap fields follow which DJ control.
# READ ONLY toward the target: OpenProcess(VM_READ | QUERY_INFORMATION),
# VirtualQueryEx, ReadProcessMemory. No debugger, no thread suspension, no
# writes (AGENTS.md evidence rule 8). Plan: .hermes/plans/2026-11-27_memory-recording.md
#
#   py tools/memrec.py session            the guided session with the user (rekordbox running)
#   py tools/memrec.py session --dry-run  every step without prompts, short holds (timing only)
#   py tools/memrec.py selftest           finds two fake controls in a child Python process
#   py tools/memrec.py session --only deck1.track   redo some controls (new folder)
#   py tools/memrec.py session --replay   no user: StemMixer plays every FLX4 control ([Midi] Replay=1)
#   py tools/memrec.py session --replay --list      show the steps and their MIDI messages
#   options: --out work/rec/<name>   --pid N (default: rekordbox.exe)
#
# Snapshots: a "dump" writes all committed private read/write memory to full.bin;
# a "compare" re-reads it and every changed 4-byte word (its 8-byte-aligned qword)
# becomes a candidate of the current control, minus the noise set (words that
# change with nothing touched) and minus dense pages (buffers). A "quick" read
# re-reads only candidate qwords; every hold takes 3 of them so a value that moves
# while the control is still can be dropped. tools/memcorr.py analyses the result.
import argparse, ctypes, ctypes.wintypes as w, json, os, re, struct, subprocess, sys, time
import numpy as np

k32 = ctypes.WinDLL('kernel32', use_last_error=True)
u32 = ctypes.WinDLL('user32')
PROCESS_VM_READ, PROCESS_QUERY_INFORMATION = 0x10, 0x400
MEM_COMMIT, MEM_PRIVATE = 0x1000, 0x20000
PAGE_READWRITE, PAGE_GUARD = 0x04, 0x100
CHUNK = 1 << 20
MAX_REGION = 256 << 20     # bigger regions are audio/GPU buffers
DENSE = 128                # >128 changed words in a 4 KB page = a buffer, not a field


class MBI(ctypes.Structure):
    _fields_ = [('BaseAddress', ctypes.c_ulonglong), ('AllocationBase', ctypes.c_ulonglong),
                ('AllocationProtect', w.DWORD), ('PartitionId', w.WORD),
                ('RegionSize', ctypes.c_ulonglong), ('State', w.DWORD), ('Protect', w.DWORD), ('Type', w.DWORD)]


k32.OpenProcess.restype = w.HANDLE
k32.VirtualQueryEx.argtypes = [w.HANDLE, ctypes.c_void_p, ctypes.POINTER(MBI), ctypes.c_size_t]
k32.VirtualQueryEx.restype = ctypes.c_size_t
k32.ReadProcessMemory.argtypes = [w.HANDLE, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t,
                                  ctypes.POINTER(ctypes.c_size_t)]


class Proc:
    def __init__(self, pid):
        self.pid = pid
        self.h = k32.OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_INFORMATION, False, pid)
        if not self.h:
            raise OSError('OpenProcess(%d) failed: %d' % (pid, ctypes.get_last_error()))
        self.buf = ctypes.create_string_buffer(CHUNK)

    def read(self, addr, n):
        buf = self.buf if n <= CHUNK else ctypes.create_string_buffer(n)
        got = ctypes.c_size_t()
        if not k32.ReadProcessMemory(self.h, ctypes.c_void_p(addr), buf, n, ctypes.byref(got)) or got.value != n:
            return None
        return buf.raw[:n]

    def q(self, a):
        b = self.read(a, 8) if a else None
        return struct.unpack('<Q', b)[0] if b else 0

    def regions(self):
        out, addr, mbi = [], 0, MBI()
        while k32.VirtualQueryEx(self.h, ctypes.c_void_p(addr), ctypes.byref(mbi), ctypes.sizeof(mbi)):
            if (mbi.State == MEM_COMMIT and mbi.Type == MEM_PRIVATE and mbi.Protect & 0xff == PAGE_READWRITE
                    and not mbi.Protect & PAGE_GUARD and mbi.RegionSize <= MAX_REGION):
                out.append((mbi.BaseAddress, mbi.RegionSize))
            addr = mbi.BaseAddress + mbi.RegionSize
            if addr >= 0x7fffffff0000:
                break
        return out

    def dump(self, path):
        """All private RW memory -> path; returns the region map [(base, size, fileoff)]."""
        rmap, off = [], 0
        with open(path, 'wb') as f:
            for base, size in self.regions():
                rmap.append((base, size, off))
                for o in range(0, size, CHUNK):
                    n = min(CHUNK, size - o)
                    f.write(self.read(base + o, n) or bytes(n))  # unreadable -> zeros (compare skips them)
                off += size
        return rmap

    def compare(self, path, rmap):
        """Qword addresses whose bytes changed since dump(), and their old qword values."""
        old = np.memmap(path, np.uint8, 'r')
        addrs, vals = [], []
        for base, size, foff in rmap:
            for o in range(0, size, CHUNK):
                n = min(CHUNK, size - o)
                new = self.read(base + o, n)
                if new is None:
                    continue
                a = old[foff + o: foff + o + n]
                aw, bw = a.view(np.uint32), np.frombuffer(new, np.uint32)
                idx = np.flatnonzero(aw != bw)
                if not len(idx):
                    continue
                page = idx >> 10
                pu, pc = np.unique(page, return_counts=True)
                idx = idx[np.isin(page, pu[pc <= DENSE])]
                if not len(idx):
                    continue
                qi = np.unique(idx >> 1)  # qword index inside the chunk
                addrs.append(np.uint64(base + o) + qi.astype(np.uint64) * np.uint64(8))
                vals.append(a.view(np.uint64)[qi])
        del old
        if not addrs:
            return np.zeros(0, np.uint64), np.zeros(0, np.uint64)
        return np.concatenate(addrs), np.concatenate(vals)

    def read_qwords(self, addrs):
        """Values of the given sorted qword addresses; ok=False where unreadable."""
        vals = np.zeros(len(addrs), np.uint64)
        ok = np.zeros(len(addrs), bool)
        if not len(addrs):
            return vals, ok
        pages = addrs >> np.uint64(12)
        # runs of consecutive pages, at most CHUNK bytes each
        brk = np.flatnonzero((np.diff(pages) > 1) | (np.diff(pages) < 0)) + 1
        starts = np.concatenate(([0], brk))
        ends = np.concatenate((brk, [len(addrs)]))
        for s, e in zip(starts, ends):
            p0, p1 = int(pages[s]), int(pages[e - 1])
            while p0 <= p1:
                pe = min(p1, p0 + CHUNK // 4096 - 1)
                lo = int(np.searchsorted(pages, np.uint64(p0), 'left'))
                hi = int(np.searchsorted(pages, np.uint64(pe), 'right'))
                blob = self.read(p0 << 12, (pe - p0 + 1) << 12)
                if blob is not None and hi > lo:
                    arr = np.frombuffer(blob, np.uint64)
                    vals[lo:hi] = arr[((addrs[lo:hi] - np.uint64(p0 << 12)) >> np.uint64(3)).astype(np.int64)]
                    ok[lo:hi] = True
                p0 = pe + 1
        return vals, ok


# ---------------------------------------------------------------- the session script

def ctl(name, kind, holds, gate='timed', quiet_exempt=False, hint=''):
    return dict(name=name, kind=kind, gate=gate, quiet_exempt=quiet_exempt, hint=hint,
                holds=[dict(label=l, pos=p, op=op, say=s) for l, p, op, s in holds])


def fader(name):
    return ctl(name, 'continuous', [('MAX', 1.0, 'dump', 'all the way UP'), ('MIN', 0.0, 'compare', 'all the way DOWN'),
                                    ('MID', 0.5, 'quick', 'to the MIDDLE'), ('MAX', 1.0, 'quick', 'all the way UP'),
                                    ('MIN', 0.0, 'quick', 'all the way DOWN'), ('MAX', 1.0, 'quick', 'all the way UP')])


def knob(name, a='RIGHT', b='LEFT', c='CENTRE'):
    return ctl(name, 'continuous', [(a, 1.0, 'dump', 'full ' + a), (b, 0.0, 'compare', 'full ' + b),
                                    (c, 0.5, 'quick', c), (a, 1.0, 'quick', 'full ' + a),
                                    (b, 0.0, 'quick', 'full ' + b), (c, 0.5, 'quick', c)])


def session_script():
    s = [ctl('noise', 'noise', [('IDLE', None, 'dump', 'hands off'), ('IDLE', None, 'compare', 'hands off'),
                                ('IDLE', None, 'compare', 'hands off')]),
         fader('deck1.fader'), fader('deck2.fader'), knob('crossfader')]
    for d in (1, 2):
        for k in ('trim', 'hi', 'mid', 'low', 'cfx'):
            s.append(knob('deck%d.%s' % (d, k)))
    s += [knob('deck1.tempo', 'TOP', 'BOTTOM', 'CENTRE'), knob('deck2.tempo', 'TOP', 'BOTTOM', 'CENTRE'),
          ctl('deck1.play', 'binary', [('PAUSED', 0.0, 'dump', 'leave deck 1 PAUSED'),
                                       ('PLAYING', 1.0, 'compare', 'press PLAY/PAUSE'),
                                       ('PAUSED', 0.0, 'quick', 'press PLAY/PAUSE'),
                                       ('PLAYING', 1.0, 'quick', 'press PLAY/PAUSE'),
                                       ('PAUSED', 0.0, 'quick', 'press PLAY/PAUSE')]),
          ctl('deck1.track', 'categorical', [('TRACK A', None, 'dump', 'leave Track A on deck 1'),
                                             ('TRACK B', None, 'compare', 'load Track B (control extended) onto deck 1'),
                                             ('TRACK A', None, 'quick', 'load Track A (marianela) back onto deck 1')],
              gate='enter', quiet_exempt=True)]
    return s


# ---------------------------------------------------------------- replay script (no user: MIDI through StemMixer)
#
# Built from rekordbox's own MidiMappings/DDJ-FLX4.midi.csv: every 14-bit knob /
# fader / slider (MSB on CC n, LSB on CC n+0x20, Pioneer order MSB then LSB),
# toggle buttons (pressed 4 times: back to where they started), momentary buttons
# (held / released) and up/down steppers (up, down, up, down). Left out on
# purpose, because they change the library or the loaded track or make sound:
# performance pads (hot cues are created/deleted by pressing them), memory cue
# Memory/Delete, Cue, loops, Load, Browse, jog rotation, TAP, tempo range,
# master mono/limiter settings.

HIRES = {  # csv function -> (our control name, per-deck?)
    'ChannelFader': ('fader', True), 'Gain': ('trim', True), 'EQHigh': ('hi', True), 'EQMid': ('mid', True),
    'EQLow': ('low', True), 'TempoSlider': ('tempo', True), 'CrossFader': ('crossfader', False),
    'CFXParameterCH1': ('deck1.cfx', False), 'CFXParameterCH2': ('deck2.cfx', False),
    'HeadphonesMix': ('headphones.mix', False), 'HeadphonesVolume': ('headphones.volume', False),
    'MasterLevel': ('master.level', False), 'FX1-1': ('fx1.level', False), 'FX2-1': ('fx2.level', False)}
TOGGLES = {'Sync': ('sync', True), 'Sync+LongPress': ('master', True), 'HeadphoneCue': ('headphonecue', True),
           'SmartCFX': ('smartcfx', False), 'SmartFader': ('smartfader', False), 'MasterCue': ('mastercue', False),
           'FX1-1On': ('fx1.on', False), 'FX2-1On': ('fx2.on', False)}
MOMENTARY = {'Shift': ('shift', True), 'JogTouch': ('jogtouch', True)}
STEPPERS = {('FX1-1Select.Up', 'FX1-1Select.Down'): 'fx1.select', ('FX2-1Select.Up', 'FX2-1Select.Down'): 'fx2.select',
            ('FX1-1BeatUp', 'FX1-1BeatDown'): 'fx1.beat', ('FX2-1BeatUp', 'FX2-1BeatDown'): 'fx2.beat'}
PAD_MODES = ['PadFx1', 'HotCueMode', 'BeatJumpMode', 'SamplerMode', 'PadFx1']  # ends in PAD FX1 (StemMixer's pads)


def flx4_csv():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from dotenv_lite import env
    p = os.path.join(env('REKORDBOX_DIR', ''), 'MidiMappings', 'DDJ-FLX4.midi.csv')
    if not os.path.exists(p):
        sys.exit('mapping not found: %s (REKORDBOX_DIR in .env)' % p)
    return p


def csv_inputs(path):
    """function -> list of (status, data1) per deck (index 0 = deck 1, or the global one)."""
    out = {}
    for line in open(path, encoding='utf-8', errors='replace'):
        f = line.rstrip('\n').split(',')
        if len(f) < 6 or f[0].startswith(('@', '#')) or not f[1] or len(f[3]) != 4:
            continue
        st, d1 = int(f[3][:2], 16), int(f[3][2:], 16)
        decks = [x for x in f[4:6] if x != '']
        out[f[1]] = [(st + int(x), d1) for x in decks] if decks else [(st, d1)]
    return out


def m(*b):
    return ' '.join('%02X' % x for x in b)


def hires_msgs(st, cc, v):
    v = max(0, min(0x3fff, int(round(v * 0x3fff)) if v != 0.5 else 0x2000))
    return [m(st, cc, v >> 7), m(st, cc + 0x20, v & 0x7f)]


def press(st, n):
    return [m(st, n, 0x7f), m(st, n, 0)]


def replay_script(csv):
    io = csv_inputs(csv)
    s = [ctl('noise', 'noise', [('IDLE', None, 'dump', 'hands off'), ('IDLE', None, 'compare', 'hands off'),
                                ('IDLE', None, 'compare', 'hands off')])]
    seq = [('MAX', 1.0, 'dump'), ('MIN', 0.0, 'compare'), ('MID', 0.5, 'quick'),
           ('MAX', 1.0, 'quick'), ('MIN', 0.0, 'quick'), ('MID', 0.5, 'quick')]
    for fn, (name, per_deck) in HIRES.items():
        for di, (st, cc) in enumerate(io.get(fn, [])):
            nm = 'deck%d.%s' % (di + 1, name) if per_deck else name
            end = 1.0 if name in ('fader',) else 0.5          # faders end up, everything else centred
            holds = [(l, p, op, '') for l, p, op in seq]
            holds[-1] = ('MAX' if end == 1.0 else 'MID', end, 'quick', '')
            c = ctl(nm, 'continuous', holds)
            for h in c['holds']:
                h['midi'] = hires_msgs(st, cc, h['pos'])
            s.append(c)
    two = [('A', None, 'dump'), ('B', None, 'compare'), ('A', None, 'quick'), ('B', None, 'quick'), ('A', None, 'quick')]
    for fn, (name, per_deck) in TOGGLES.items():
        for di, (st, n) in enumerate(io.get(fn, [])):
            c = ctl('deck%d.%s' % (di + 1, name) if per_deck else name, 'categorical',
                    [(l, p, op, '') for l, p, op in two], quiet_exempt=True)
            for hi, h in enumerate(c['holds']):
                h['midi'] = press(st, n) if hi else []
            s.append(c)
    play = io['PlayPause'][0]  # deck 1 only: playhead / playing flag cross-check
    c = ctl('deck1.play', 'binary', [('PAUSED', 0.0, 'dump', ''), ('PLAYING', 1.0, 'compare', ''), ('PAUSED', 0.0, 'quick', ''),
                                     ('PLAYING', 1.0, 'quick', ''), ('PAUSED', 0.0, 'quick', '')], quiet_exempt=True)
    for hi, h in enumerate(c['holds']):
        h['midi'] = press(*play) if hi else []
    s.append(c)
    for fn, (name, per_deck) in MOMENTARY.items():
        for di, (st, n) in enumerate(io.get(fn, [])):
            c = ctl('deck%d.%s' % (di + 1, name) if per_deck else name, 'binary',
                    [('UP', 0.0, 'dump', ''), ('DOWN', 1.0, 'compare', ''), ('UP', 0.0, 'quick', ''),
                     ('DOWN', 1.0, 'quick', ''), ('UP', 0.0, 'quick', '')], quiet_exempt=True)
            for hi, h in enumerate(c['holds']):
                h['midi'] = [] if hi == 0 else [m(st, n, 0x7f if h['label'] == 'DOWN' else 0)]
            s.append(c)
    for (up, down), name in STEPPERS.items():
        if up not in io or down not in io:
            continue
        u, d = io[up][0], io[down][0]
        c = ctl(name, 'categorical', [(l, p, op, '') for l, p, op in two], quiet_exempt=True)
        for hi, h in enumerate(c['holds']):
            h['midi'] = [] if hi == 0 else press(*(u if h['label'] == 'B' else d))
        s.append(c)
    for di in range(2):
        modes = [io[x][di] for x in PAD_MODES if x in io and len(io[x]) > di]
        if len(modes) != len(PAD_MODES):
            continue
        c = ctl('deck%d.padmode' % (di + 1), 'categorical',
                [(PAD_MODES[i], None, 'dump' if i == 0 else 'compare' if i == 1 else 'quick', '') for i in range(len(modes))],
                quiet_exempt=True)
        for hi, h in enumerate(c['holds']):
            h['midi'] = press(*modes[hi])
        s.append(c)
    return s


class PipeMover:
    """Sends each hold's MIDI through StemMixer's replay pipe ([Midi] Replay=1)."""
    def __init__(self):
        try:
            self.f = open(r'\\.\pipe\StemMixerMidi', 'w', buffering=1)
        except OSError as e:
            sys.exit('cannot open \\\\.\\pipe\\StemMixerMidi (%s): is [Midi] Replay=1 set in the installed '
                     'StemMixer.ini and rekordbox restarted?' % e)

    def __call__(self, c, hi, h):
        for msg in h.get('midi', []):
            self.f.write(msg + '\n')
            time.sleep(0.03)  # a hand never sends faster; rekordbox handles each message
        print('   %s -> %s  %s' % (c['name'], h['label'], ' | '.join(h.get('midi', [])) or '(no MIDI)'), flush=True)
        return 'ok'

    def close(self):
        self.f.close()


# ---------------------------------------------------------------- roots (pointer chains, rekordbox only)

def rekordbox_pid():
    out = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq rekordbox.exe', '/FO', 'CSV', '/NH'],
                         capture_output=True, text=True).stdout
    p = [int(l.split('","')[1]) for l in out.splitlines() if l.startswith('"rekordbox.exe"')]
    if not p:
        sys.exit('rekordbox is not running')
    return p[0]


def image_range(proc):
    mods = (ctypes.c_void_p * 1)()
    need = w.DWORD()
    ctypes.windll.psapi.EnumProcessModulesEx(proc.h, mods, ctypes.sizeof(mods), ctypes.byref(need), 3)
    base = mods[0]
    lfanew = struct.unpack('<I', proc.read(base + 0x3c, 4))[0]
    size = struct.unpack('<I', proc.read(base + lfanew + 0x50, 4))[0]  # OptionalHeader.SizeOfImage
    return base, base + size


def class_name(proc, obj, ib):
    vt = proc.q(obj)
    col = proc.q(vt - 8) if vt else 0
    b = proc.read(col + 12, 4) if col else None
    if not b:
        return None
    td = ib + struct.unpack('<I', b)[0]
    raw = proc.read(td + 0x10, 128)
    return raw.split(b'\0')[0].decode('latin1') if raw else None


def deck_roots(proc):
    log = open(os.path.join(os.environ['LOCALAPPDATA'], 'StemMixer.log'), encoding='utf-8', errors='replace').read()
    log = log[log.rfind('StemMixer loaded'):]
    m = re.findall(r'graph ([0-9A-F]+) registered', log)
    if not m:
        return []
    g = int(m[0], 16)
    data, n = proc.q(g + 0x430), struct.unpack('<i', proc.read(g + 0x43c, 4) or b'\0\0\0\0')[0]
    roots = []
    for i in range(min(n, 4)):
        sender = proc.q(data + 8 * i)
        iface = proc.q(sender + 0x50)
        state = proc.q(iface + 0x120)
        d = 'deck%d' % (i + 1)
        roots += [(d + '.sender', sender), (d + '.iface', iface), (d + '.core', proc.q(iface + 0x100)),
                  (d + '.source', proc.q(proc.q(iface + 0x100) + 0x2c8)), (d + '.state(iface+0x120)', state),
                  (d + '.uiplayer(state+0x30)', proc.q(state + 0x30)), (d + '.behavior(iface+0x168)', proc.q(iface + 0x168))]
    return [(n_, a) for n_, a in roots if a]


def juce_roots(proc):
    """Every visible JUCE component of the main window, named by its path of component names."""
    u32.GetWindowLongPtrW.restype = ctypes.c_longlong
    u32.GetWindowLongPtrW.argtypes = [ctypes.c_void_p, ctypes.c_int]
    u32.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    u32.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
    hw = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def cb(h, _):
        p = ctypes.c_ulong()
        u32.GetWindowThreadProcessId(h, ctypes.byref(p))
        t = ctypes.create_unicode_buffer(64)
        u32.GetWindowTextW(h, t, 64)
        if p.value == proc.pid and t.value == 'rekordbox' and u32.IsWindowVisible(ctypes.c_void_p(h)):
            hw.append(h)
        return True
    u32.EnumWindows(cb, 0)
    out = []
    for h in hw:
        top = proc.q(u32.GetWindowLongPtrW(h, 8) + 8)  # juce_layout::kPeerFromHwnd -> peer -> component

        def walk(c, path, depth):
            if not c or depth > 40 or len(out) > 20000:
                return
            np_ = proc.q(c + 8)
            raw = proc.read(np_, 64) if np_ else None
            name = raw.split(b'\0')[0].decode('utf-8', 'replace') if raw else ''
            p = path + '/' + (name or '?')
            out.append(('juce:' + p, c))
            data = proc.q(c + 0x58)
            cnt = struct.unpack('<i', proc.read(c + 0x64, 4) or b'\0\0\0\0')[0]
            for i in range(min(max(cnt, 0), 500)):
                walk(proc.q(data + 8 * i), p, depth + 1)
        walk(top, '', 0)
    return out


def root_map(proc):
    """Deck objects first (3 levels), then the JUCE components (2 levels), each
    with its own budget so the many JUCE components cannot crowd out the decks."""
    seen, cls_cache = set(), {}
    out = bfs(proc, deck_roots(proc), seen, cls_cache, depth=3, cap=30000, max_s=60)
    out += bfs(proc, juce_roots(proc), seen, cls_cache, depth=2, cap=30000, max_s=60)
    return out


def bfs(proc, roots, seen, cls_cache, depth=3, window=0x1000, cap=30000, max_reads=200000, max_s=60):
    """BFS over C++ objects (first qword = a vtable inside the image). One read per
    visited pointer; pointers are only followed when they land in private RW memory,
    and the walk stops at cap / max_reads / max_s."""
    ib, ie = image_range(proc)
    regs = proc.regions()
    rlo = np.array([b for b, _ in regs], np.uint64)
    rhi = np.array([b + s for b, s in regs], np.uint64)
    from collections import deque
    queue = deque((n, a, 0, True) for n, a in roots if a not in seen)
    seen.update(a for _, a, _, _ in queue)
    out, reads, t0 = [], 0, time.time()
    while queue and len(out) < cap and reads < max_reads and time.time() - t0 < max_s:
        name, obj, dep, is_root = queue.popleft()
        blob = proc.read(obj, window) or proc.read(obj, 0x100)
        reads += 1
        if blob is None:
            continue
        vt = struct.unpack_from('<Q', blob)[0]
        if not is_root and not (ib <= vt < ie):
            continue  # not a C++ object
        out.append(dict(path=name, addr=obj, size=len(blob), vt=(vt - ib) if ib <= vt < ie else None))
        if dep >= depth:
            continue
        arr = np.frombuffer(blob[:len(blob) & ~7], np.uint64)
        i = np.searchsorted(rlo, arr, 'right') - 1
        good = np.flatnonzero((i >= 0) & (arr < rhi[np.clip(i, 0, len(rhi) - 1)]) & ((arr & np.uint64(7)) == 0))
        for off in good:
            v = int(arr[off])
            if v not in seen:
                seen.add(v)
                queue.append(('%s->+%#x' % (name, int(off) * 8), v, dep + 1, False))
    print('   root map: %d objects, %d reads, %.1f s%s' % (len(out), reads, time.time() - t0,
          ' (stopped at a limit)' if queue else ''), flush=True)
    for e in out:
        if e['vt'] is not None:
            if e['vt'] not in cls_cache:
                cls_cache[e['vt']] = class_name(proc, e['addr'], ib)
            e['cls'] = cls_cache[e['vt']]
    return out


# ---------------------------------------------------------------- the recorder

class Recorder:
    def __init__(self, proc, out, script, mover, hold_s=3.0, settle_s=1.0):
        self.p, self.out, self.script, self.mover = proc, out, script, mover
        self.hold_s, self.settle_s = hold_s, settle_s
        os.makedirs(out, exist_ok=True)
        self.full = os.path.join(out, 'full.bin')
        self.noise = np.zeros(0, np.uint64)
        self.cands = {}      # control -> sorted qword addresses
        self.reads = {}      # control -> list of (snap index, values, ok)
        self.snaps = []      # meta per snapshot
        self.attempt = {}
        self.log = open(os.path.join(out, 'session.log'), 'a', encoding='utf-8')
        json.dump(script, open(os.path.join(out, 'script.json'), 'w'), indent=1)

    def say(self, *a):
        s = ' '.join(str(x) for x in a)
        print(s, flush=True)
        self.log.write(time.strftime('%H:%M:%S ') + s + '\n')
        self.log.flush()

    def snap(self, control, hold, label, rep, own_vals=None):
        """One quick read of every control's candidates (own_vals: this control's values from a dump)."""
        i = len(self.snaps)
        self.snaps.append(dict(i=i, control=control, attempt=self.attempt.get(control, 0), hold=hold,
                               label=label, rep=rep, t=time.time()))
        for c, addrs in self.cands.items():
            if c == control and own_vals is not None:
                v, ok = own_vals, np.ones(len(addrs), bool)
            else:
                v, ok = self.p.read_qwords(addrs)
            self.reads.setdefault(c, []).append((i, v, ok))

    def run_control(self, c):
        name = c['name']
        self.attempt[name] = self.attempt.get(name, -1) + 1
        rmap, dump_vals = None, None
        for hi, h in enumerate(c['holds']):
            r = self.mover(c, hi, h)
            if r in ('redo', 'quit'):
                return r
            time.sleep(self.settle_s)
            t0 = time.time()
            if h['op'] == 'dump':
                rmap = self.p.dump(self.full)
                self.say('   dump: %d regions, %.0f MB, %.1f s' % (len(rmap), sum(r[1] for r in rmap) / 2**20, time.time() - t0))
                json.dump(rmap, open(os.path.join(self.out, 'full.json'), 'w'))
                self.cands.pop(name, None)  # redo: forget the previous attempt
                self.reads.pop(name, None)
                self.snap(name, hi, h['label'], 0)
            elif h['op'] == 'compare':
                addrs, old = self.p.compare(self.full, rmap)
                n0 = len(addrs)
                keep = ~np.isin(addrs, self.noise)
                addrs, old = addrs[keep], old[keep]
                if c['kind'] == 'noise':
                    self.noise = np.union1d(self.noise, addrs)
                    self.say('   noise: +%d qwords (total %d), %.1f s' % (len(addrs), len(self.noise), time.time() - t0))
                    continue
                order = np.argsort(addrs)
                addrs, old = addrs[order], old[order]
                self.say('   compare: %d changed qwords, %d after noise, %.1f s' % (n0, len(addrs), time.time() - t0))
                # the dump hold's values for this control's new candidates
                prev = self.snaps[-1]['i'] if self.snaps else None
                self.cands[name] = addrs
                self.reads.setdefault(name, [])
                if prev is not None:
                    self.reads[name].append((prev, old, np.ones(len(addrs), bool)))
                for rep in range(3):
                    self.snap(name, hi, h['label'], rep)
                    time.sleep(self.hold_s / 3)
            else:
                for rep in range(3):
                    self.snap(name, hi, h['label'], rep)
                    time.sleep(self.hold_s / 3)
        return 'ok'

    def run(self, controls):
        for c in controls:
            while True:
                self.say('== %s' % c['name'])
                r = self.run_control(c)
                if r != 'redo':
                    break
                self.say('   redo %s' % c['name'])
            if r == 'quit':
                self.say('stopped by the user')
                break
            self.save()
        self.save()

    def save(self):
        with open(os.path.join(self.out, 'snaps.json'), 'w') as f:
            json.dump(self.snaps, f)
        np.save(os.path.join(self.out, 'noise.npy'), self.noise)
        for c, addrs in self.cands.items():
            rows = [(i, v, ok) for i, v, ok in self.reads.get(c, []) if len(v) == len(addrs)]
            np.savez(os.path.join(self.out, 'cand_%s.npz' % c), addrs=addrs,
                     snaps=np.array([r[0] for r in rows], np.int32),
                     vals=np.array([r[1] for r in rows], np.uint64).reshape(len(rows), len(addrs)),
                     ok=np.array([r[2] for r in rows], bool).reshape(len(rows), len(addrs)))


def beep(hz=1000, ms=150):
    try:
        import winsound
        winsound.Beep(hz, ms)
    except Exception:
        pass


def interactive_mover(c, hi, h):
    import msvcrt
    while msvcrt.kbhit():
        k = msvcrt.getwch().lower()
        if k == 'r':
            return 'redo'
        if k == 'q':
            return 'quit'
    what = '%s -> %s' % (c['name'], h['say'] or h['label'])
    if c['gate'] == 'enter':
        print('   %s, then press Enter (r = redo this control, q = quit)' % what, flush=True)
        beep()
        while True:
            k = msvcrt.getwch().lower()
            if k == '\r':
                return 'ok'
            if k in 'rq':
                return {'r': 'redo', 'q': 'quit'}[k]
    print('   %s  in 3..' % what, end='', flush=True)
    for n in (2, 1):
        time.sleep(1)
        print(' %d..' % n, end='', flush=True)
    time.sleep(1)
    beep()
    print(' NOW%s' % ('  (hold until DONE)' if h['op'] != 'quick' else ''), flush=True)
    return 'ok'


def session(args):
    pid = args.pid or rekordbox_pid()
    proc = Proc(pid)
    out = args.out or os.path.join('work', 'rec', time.strftime('%Y%m%d-%H%M%S') +
                                   ('-dry' if args.dry_run else '-replay' if args.replay else ''))
    script = replay_script(flx4_csv()) if args.replay else session_script()
    if args.list:
        for c in script:
            print('%-20s %-11s %s' % (c['name'], c['kind'], ' '.join(h['label'] for h in c['holds'])))
            for h in c['holds']:
                if h.get('midi'):
                    print('    %-8s %s' % (h['label'], ' | '.join(h['midi'])))
        print('%d controls, %d holds' % (len(script), sum(len(c['holds']) for c in script)))
        return 0
    if args.only:  # redo some controls into a new folder; the noise step always runs first
        names = set(args.only.split(','))
        unknown = names - {c['name'] for c in script}
        if unknown:
            sys.exit('unknown control(s): %s' % ', '.join(sorted(unknown)))
        script = [c for c in script if c['kind'] == 'noise' or c['name'] in names]
    mover = None
    if args.dry_run:
        rec = Recorder(proc, out, script, lambda c, hi, h: 'ok', hold_s=0.3, settle_s=0.1)
    elif args.replay:
        print('Replay recording to %s: StemMixer plays every control through the pipe; do not touch the '
              'controller or rekordbox until it says done (~20 min). Both decks stopped, master volume low.' % out)
        mover = PipeMover()
        rec = Recorder(proc, out, script, mover, hold_s=1.5, settle_s=0.7)
    else:
        print(__doc__ if False else 'Recording to %s. Move only the named control, on the beep; hold it until the next one.' % out)
        print('Before starting: Track A on deck 1, Track B on deck 2, both stopped, master volume low.')
        input('Press Enter to start...')
        rec = Recorder(proc, out, script, interactive_mover)
    t0 = time.time()
    rec.run(script)
    if mover:
        mover.close()
    rec.say('== roots')
    roots = root_map(proc)
    json.dump(roots, open(os.path.join(out, 'roots.json'), 'w'))
    rec.say('   %d root objects' % len(roots))
    rmap = proc.dump(os.path.join(out, 'final.bin'))  # for memcorr's reverse pointer search
    json.dump(rmap, open(os.path.join(out, 'final.json'), 'w'))
    if os.path.exists(rec.full):
        os.remove(rec.full)
    rec.say('done in %.0f s: %s' % (time.time() - t0, ', '.join('%s %d' % (c, len(a)) for c, a in rec.cands.items())))
    rec.say('next: py tools/memcorr.py %s' % out)


# ---------------------------------------------------------------- selftest

CHILD = r'''
import ctypes, struct, sys, threading, time, random
bufs = [ctypes.create_string_buffer(0x10000) for _ in range(3)]
fader = ctypes.c_float.from_buffer(bufs[0], 0x2a4)
knob = ctypes.c_double.from_buffer(bufs[1], 0x110)
decoy = ctypes.c_float.from_buffer(bufs[2], 0x40)
tick = ctypes.c_uint32.from_buffer(bufs[2], 0x80)
churn = [ctypes.create_string_buffer(0x1000) for _ in range(64)]
def bg():
    while True:
        tick.value += 1
        ctypes.memset(churn[random.randrange(64)], random.randrange(256), 0x1000)
        time.sleep(0.01)
threading.Thread(target=bg, daemon=True).start()
fader.value, knob.value = 0.75, 0.5
print(ctypes.addressof(fader), ctypes.addressof(knob), ctypes.addressof(decoy), flush=True)
for line in sys.stdin:
    k, v = line.split()
    if k == 'fader': fader.value = float(v)
    if k == 'knob': knob.value = float(v)
    decoy.value = random.random()
    print('ok', flush=True)
'''


def selftest(args):
    child = subprocess.Popen([sys.executable, '-c', CHILD], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    fa, ka, da = map(int, child.stdout.readline().split())
    out = args.out or os.path.join('work', 'rec', 'selftest')
    script = [session_script()[0], fader('fader'), knob('knob')]
    script[0]['holds'] = script[0]['holds'][:2]

    def mover(c, hi, h):
        if c['name'] in ('fader', 'knob'):
            child.stdin.write('%s %r\n' % (c['name'], {1.0: 1.0, 0.0: 0.0, 0.5: 0.37}[h['pos']]))
            child.stdin.flush()
            child.stdout.readline()
        return 'ok'
    try:
        rec = Recorder(Proc(child.pid), out, script, mover, hold_s=0.3, settle_s=0.05)
        rec.run(script)
    finally:
        child.kill()
    sys.path.insert(0, os.path.dirname(__file__))
    import memcorr
    res = memcorr.analyse(out)
    found = {c: [(r['addr'], r['type']) for r in rows[:3]] for c, rows in res.items()}
    ok = (found.get('fader', [(0,)])[0] == (fa, 'f32') and found.get('knob', [(0,)])[0] == (ka, 'f64')
          and all(a != da for rows in found.values() for a, _ in rows))
    print('selftest: fader %#x knob %#x decoy %#x -> %s' % (fa, ka, da, {c: [(hex(a), t) for a, t in v] for c, v in found.items()}))
    print('SELFTEST PASS' if ok else 'SELFTEST FAIL')
    return 0 if ok else 1


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['session', 'selftest'])
    ap.add_argument('--out')
    ap.add_argument('--pid', type=int)
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--replay', action='store_true', help='no user: play every FLX4 control via StemMixer ([Midi] Replay=1)')
    ap.add_argument('--list', action='store_true', help='print the session steps (and MIDI) and exit')
    ap.add_argument('--only', help='comma-separated controls to record again (new folder), e.g. deck1.track')
    a = ap.parse_args()
    sys.exit(selftest(a) if a.cmd == 'selftest' else session(a))
