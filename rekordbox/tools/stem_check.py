# Live check of the stem controls, driven by the MIDI replay pipe through
# StemMixer's own controller path ("C <hex>" lines: HandleMidi first, exactly
# like the real controller), no mouse, no memory writes.
#
#   py tools/stem_check.py                  decks 1 and 2, every stem the track has
#   py tools/stem_check.py --rbdir "D:\Apps\rekordbox 7.2.19"   ini of another install
#   py tools/stem_check.py --dry-run        print the steps and their MIDI
#
# Needs: rekordbox + StemMixer running, [Midi] Replay=1, ModifierTap=2, the
# controller plugged in (replay waits for rekordbox to open it), tracks on decks
# 1 and 2 (py tools/live_check.py --prepare --stop loads them), decks paused.
# Per deck and stem (pad + jog keys from the installed StemMixer.ini):
#   tap        -> killed: published level 0, the part's live gain 0.0
#   tap again  -> unity:  level 128/255, gain 1.0
#   hold + 100 jog ticks down, release -> level ~118/255 (JogSensitivity 0.1),
#                live gain == the exe's gain table at that level, no tap on
#                release, and the jog never reached rekordbox (deck position
#                unchanged), other stems untouched
#   IN / OUT rule (AGENTS.md MIDI): tap after the fade down -> killed; hold +
#                jog up -> ~10/255; tap after the fade up -> unity
# Exit 0 only if every check PASSes. Output also goes to work/live/stem-<time>.txt.
#
# macOS (python3 tools/stem_check.py; ini and log in their Mac places, replay
# socket): no foreign-process reads, so "gain" is StemMixer's own log line of
# the setPartIsoValue call it made, logged on each tap / jog release and only
# lines newer than the step count (value must equal the published level / 255,
# gain = the exe's ISOLATOR_GAIN_TABLE entry StemMixer read) - it proves the
# call, not rekordbox's live part gain. BASS is skipped while StemMixer logs
# "stem mode: 3 stems".
import argparse, configparser, os, re, struct, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from dotenv_lite import env
from deckstate import open_view, read_block
import replay

STEMS = ['VOCAL', 'INST', 'BASS', 'DRUMS']  # DeckState.stems order (kStemNames)
UNITY = 128
LINES = []


def out(s=''):
    print(s, flush=True)
    LINES.append(s)


class Checks:
    def __init__(self):
        self.n_pass = self.n_fail = 0

    def check(self, ok, name, detail):
        out('%s %-24s %s' % ('PASS' if ok else 'FAIL', name, detail))
        self.n_pass += bool(ok)
        self.n_fail += not ok
        return ok


def load_ini(rbdir):
    cp = configparser.ConfigParser(strict=False, interpolation=None)
    cp.optionxform = str
    cp.read(replay.stemmixer_ini(rbdir), encoding='utf-8-sig')
    return cp


def log_session():
    log = open(replay.stemmixer_log(), encoding='utf-8', errors='replace').read()
    return log[log.rfind('StemMixer loaded' if replay.IS_MAC else 'rekordbox build '):]


class Live:
    """Read-only view of the parts' live gains (same chain as tools/gains.py)."""
    def __init__(self, session):
        import mem, offtables
        self.m = mem
        self.graph = int(re.findall(r'graph ([0-9A-F]+) registered', session)[0], 16)
        table = re.search(r'-> table ([\d.]+)', session).group(1)
        rva = int(re.search(r'kRvaIsoGainTable\s*=\s*(0x[0-9a-fA-F]+)', offtables.source(table)).group(1), 16)
        base = mem.image_base()
        self.table = struct.unpack('<256f', mem.read(base + rva, 1024))
        self.version = table

    def gains(self, deck):
        m = self.m
        data = m.q(self.graph + 0x430)
        src = m.q(m.q(m.q(m.q(data + 8 * deck) + 0x50) + 0x100) + 0x2c8)
        cnt, arr = m.d(src + 0x104), m.q(src + 0xf8)
        return [struct.unpack('<f', m.read(m.q(arr + 8 * k) + 4, 4))[0] for k in range(min(cnt or 0, 8))]

    def gain(self, d, s, pos, lv):
        """(gain, ok, note) of part `pos` on deck d; ok: the read worked."""
        g = self.gains(d - 1)
        return (g[pos], True, '') if pos < len(g) else (None, False, 'no part %d' % pos)

    def has_part(self, d, s, pos):
        return pos < len(self.gains(d - 1))

    def mark(self):
        pass  # live reads need no log position


class LogLive:
    """macOS: StemMixer's own "setPartIsoValue" log lines (see the header)."""
    LINE = re.compile(r'deck (\d): (\w+) setPartIsoValue part (\d+) value ([\d.]+), gain table ([\d.]+)')

    def __init__(self, session):
        modes = re.findall(r'stem mode: (\d) stems', session)
        self.stems = int(modes[-1]) if modes else None
        self.version = 'macOS (symbols)'
        self.pos = 0

    def mark(self):
        """Only lines written after this count (StemMixer logs on a tap / jog release)."""
        self.pos = os.path.getsize(replay.stemmixer_log())

    def _new_lines(self):
        with open(replay.stemmixer_log(), 'rb') as f:
            f.seek(self.pos)
            return f.read().decode('utf-8', 'replace')

    def gain(self, d, s, pos, lv):
        last = None
        t0 = time.time()
        while last is None and time.time() - t0 < 2.0:  # the tap's line is written on the main thread
            for m in self.LINE.finditer(self._new_lines()):
                if int(m.group(1)) == d and m.group(2) == s:
                    last = m
            if last is None:
                time.sleep(0.1)
        if not last:
            return None, False, 'no new setPartIsoValue line'
        value, gain = float(last.group(4)), float(last.group(5))
        ok = abs(value - lv / 255.0) < 1e-5
        return gain, ok, 'logged value %.6f%s' % (value, '' if ok else ' != level/255')

    def has_part(self, d, s, pos):
        return not (s == 'BASS' and self.stems == 3)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rbdir', default=env('REKORDBOX_DIR'), help='Windows: the install with StemMixer.ini')
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--ticks', type=int, default=100)
    ap.add_argument('--controller', help='the plugged-in controller\'s [Controller.<name>] (default: the first one)')
    a = ap.parse_args()
    ini = load_ini(a.rbdir)
    midi = ini['Midi'] if ini.has_section('Midi') else {}
    ctrls = [x for x in ini.sections() if x.startswith('Controller.')]
    sec = 'Controller.' + a.controller if a.controller else (ctrls[0] if ctrls else None)
    if sec not in ini:
        sys.exit('no [%s] in %s (have: %s)' % (sec or 'Controller.*', replay.stemmixer_ini(a.rbdir), ', '.join(ctrls) or 'none'))
    ctrl = ini[sec]
    parts = {s: int(ini['Parts'].get(s, d)) for s, d in zip(STEMS, (1, 0, 3, 2))} if ini.has_section('Parts') \
        else dict(zip(STEMS, (1, 0, 3, 2)))
    sens = float(ctrl.get('JogSensitivity', '0.1'))
    enc = int(ctrl.get('JogEncoding', '64'))
    down = '3F' if enc == 64 else '7F'  # one tick down
    up = '41' if enc == 64 else '01'    # one tick up
    decks = []
    for d in (1, 2):
        pads = {s: ctrl.get('Deck%d.%s' % (d, s)) for s in STEMS}
        jog = (ctrl.get('Deck%d.Jog' % d) or '').split()
        jogcc = ' '.join(jog[:2]) if len(jog) >= 2 and jog[0][0] in 'Bb' else None
        decks.append((d, pads, jogcc))

    C = Checks()
    if not C.check(midi.get('Replay') == '1', 'ini Replay=1', replay.stemmixer_ini(a.rbdir)) or \
       not C.check(midi.get('ModifierTap', '2') == '2', 'ini ModifierTap=2', 'tap flips the stem'):
        return finish(C)

    if a.dry_run:
        for d, pads, jogcc in decks:
            for s in STEMS:
                if pads[s]:
                    out('deck %d %-5s tap: C %s 7F | C %s 00   jog: %d x C %s %s' % (d, s, pads[s], pads[s], a.ticks, jogcc, down))
        return 0

    view, err = open_view()
    if not C.check(view is not None, 'mapping', 'deck state %s' % ('open' if view else 'missing (%d)' % err)):
        return finish(C)
    live = LogLive(log_session()) if replay.IS_MAC else Live(log_session())
    out('[%s], table %s, JogSensitivity %g, %d jog ticks' % (sec, live.version, sens, a.ticks))
    if replay.IS_MAC:
        out('macOS: "gain" = StemMixer\'s logged setPartIsoValue call + gain table entry, not rekordbox\'s live part gain')
    try:
        pipe = replay.open_replay()
    except OSError as e:
        C.check(False, 'pipe', str(e))
        return finish(C)

    def send(*msgs, gap=0.03):
        for msg in msgs:
            pipe.write('C ' + msg + '\n')
            time.sleep(gap)

    def snap():
        time.sleep(0.4)  # DeckStateThread: 5 ms; SetPartIso: immediate
        return read_block(view)

    def level(b, d, s):
        return round(b.deck[d - 1].stems[STEMS.index(s)] * 255)

    for d, pads, jogcc in decks:
        b = snap()
        if not C.check(b.deck[d - 1].contentId != 0, 'deck%d.track' % d, 'content ID %d' % b.deck[d - 1].contentId):
            continue
        if b.deck[d - 1].playing:
            C.check(False, 'deck%d.paused' % d, 'deck plays; pause it (py tools/live_check.py --stop)')
            continue
        for s in STEMS:
            pos = parts[s] + 1  # the part array is one-based (tools/gains.py)
            if not pads[s] or not live.has_part(d, s, pos):
                out('skip deck%d.%s: %s' % (d, s, 'no pad in the ini' if not pads[s] else 'track has no such part (3-stem mode)'))
                continue
            name = 'deck%d.%s' % (d, s)
            b = snap()
            for _ in range(2):  # start from unity: at most two taps (kill, then 0 dB)
                if level(b, d, s) == UNITY:
                    break
                send(pads[s] + ' 7F', pads[s] + ' 00')
                b = snap()
            others = [level(b, d, t) for t in STEMS if t != s]

            live.mark()
            send(pads[s] + ' 7F', pads[s] + ' 00')
            b = snap()
            lv = level(b, d, s)
            g, gok, note = live.gain(d, s, pos, lv)
            C.check(lv == 0 and gok and g == 0.0, name + '.tap', 'killed: level %d, gain %s %s' % (lv, g, note))

            live.mark()
            send(pads[s] + ' 7F', pads[s] + ' 00')
            b = snap()
            lv = level(b, d, s)
            g, gok, note = live.gain(d, s, pos, lv)
            C.check(lv == UNITY and gok and abs(g - 1.0) < 1e-6, name + '.tap2', 'unity: level %d, gain %s %s' % (lv, g, note))

            if jogcc:
                p0 = b.deck[d - 1].positionSec
                live.mark()
                send(pads[s] + ' 7F')
                send(*[jogcc + ' ' + down] * a.ticks, gap=0.004)
                send(pads[s] + ' 00')
                b = snap()
                lv = level(b, d, s)
                g, gok, note = live.gain(d, s, pos, lv)
                want = UNITY - a.ticks * sens
                if replay.IS_MAC:  # the logged gain is the table entry itself; the value is what is checked
                    C.check(lv == round(want) and gok, name + '.jog', 'level %d (want ~%.0f), gain %s %s' % (lv, want, g, note))
                else:
                    C.check(lv == round(want) and gok and abs(g - live.table[lv]) < 1e-6, name + '.jog',
                            'level %d (want ~%.0f), gain %.4f == table[%d] %.4f' % (lv, want, g, lv, live.table[lv]))
                C.check(abs(b.deck[d - 1].positionSec - p0) < 0.01, name + '.jogSwallowed',
                        'deck position %.3f -> %.3f s' % (p0, b.deck[d - 1].positionSec))
                # IN / OUT rule (TrackInOut): turning an IN stem down keeps it IN, so
                # the tap finishes the fade - killed; turning an OUT stem up keeps it
                # OUT, so the tap brings it to 0 dB.
                send(pads[s] + ' 7F', pads[s] + ' 00')
                b = snap()
                C.check(level(b, d, s) == 0, name + '.fadeDownTap', 'IN stem turned down, tap -> killed: level %d' % level(b, d, s))
                send(pads[s] + ' 7F')
                send(*[jogcc + ' ' + up] * a.ticks, gap=0.004)
                send(pads[s] + ' 00')
                b = snap()
                lv = level(b, d, s)
                C.check(lv == round(a.ticks * sens), name + '.jogUp', 'OUT stem turned up: level %d (want ~%.0f)' % (lv, a.ticks * sens))
                send(pads[s] + ' 7F', pads[s] + ' 00')
                b = snap()
                C.check(level(b, d, s) == UNITY, name + '.fadeUpTap', 'OUT stem turned up, tap -> unity: level %d' % level(b, d, s))
            now = [level(b, d, t) for t in STEMS if t != s]
            C.check(now == others, name + '.others', 'other stems %s -> %s' % (others, now))
    pipe.close()
    return finish(C)


def finish(C):
    out('summary: %d PASS, %d FAIL' % (C.n_pass, C.n_fail))
    os.makedirs('work/live', exist_ok=True)
    p = os.path.join('work', 'live', 'stem-%s.txt' % time.strftime('%Y%m%d-%H%M%S'))
    open(p, 'w', encoding='utf-8').write('\n'.join(LINES) + '\n')
    out('written ' + p)
    return 0 if C.n_fail == 0 else 1


if __name__ == '__main__':
    sys.exit(main())
