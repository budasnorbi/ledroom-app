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
import argparse, configparser, os, re, struct, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from dotenv_lite import env
from deckstate import open_view, read_block
import offtables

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
    cp.read(os.path.join(rbdir, 'StemMixer.ini'), encoding='utf-8-sig')
    return cp


def log_session():
    log = open(os.path.join(os.environ['LOCALAPPDATA'], 'StemMixer.log'), encoding='utf-8', errors='replace').read()
    return log[log.rfind('rekordbox build '):]


class Live:
    """Read-only view of the parts' live gains (same chain as tools/gains.py)."""
    def __init__(self, session):
        import mem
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rbdir', default=env('REKORDBOX_DIR'))
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--ticks', type=int, default=100)
    a = ap.parse_args()
    ini = load_ini(a.rbdir)
    midi = ini['Midi'] if ini.has_section('Midi') else {}
    parts = {s: int(ini['Parts'].get(s, d)) for s, d in zip(STEMS, (1, 0, 3, 2))} if ini.has_section('Parts') \
        else dict(zip(STEMS, (1, 0, 3, 2)))
    sens = float(midi.get('JogSensitivity', '0.1'))
    enc = int(midi.get('JogEncoding', '64'))
    down = '3F' if enc == 64 else '7F'  # one tick down
    up = '41' if enc == 64 else '01'    # one tick up
    decks = []
    for d in (1, 2):
        pads = {s: midi.get('Deck%d.%s' % (d, s)) for s in STEMS}
        jog = (midi.get('Deck%d.Jog' % d) or '').split()
        jogcc = ' '.join(jog[:2]) if len(jog) >= 2 and jog[0][0] in 'Bb' else None
        decks.append((d, pads, jogcc))

    C = Checks()
    if not C.check(midi.get('Replay') == '1', 'ini Replay=1', a.rbdir) or \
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
    live = Live(log_session())
    out('table %s, JogSensitivity %g, %d jog ticks' % (live.version, sens, a.ticks))
    try:
        pipe = open(r'\\.\pipe\StemMixerMidi', 'w', buffering=1)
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
        g0 = live.gains(d - 1)
        for s in STEMS:
            pos = parts[s] + 1  # the part array is one-based (tools/gains.py)
            if not pads[s] or pos >= len(g0):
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

            send(pads[s] + ' 7F', pads[s] + ' 00')
            b = snap()
            g = live.gains(d - 1)
            C.check(level(b, d, s) == 0 and g[pos] == 0.0, name + '.tap', 'killed: level %d, gain %.3f' % (level(b, d, s), g[pos]))

            send(pads[s] + ' 7F', pads[s] + ' 00')
            b = snap()
            g = live.gains(d - 1)
            C.check(level(b, d, s) == UNITY and abs(g[pos] - 1.0) < 1e-6, name + '.tap2',
                    'unity: level %d, gain %.3f' % (level(b, d, s), g[pos]))

            if jogcc:
                p0 = b.deck[d - 1].positionSec
                send(pads[s] + ' 7F')
                send(*[jogcc + ' ' + down] * a.ticks, gap=0.004)
                send(pads[s] + ' 00')
                b = snap()
                g = live.gains(d - 1)
                lv = level(b, d, s)
                want = UNITY - a.ticks * sens
                C.check(lv == round(want) and abs(g[pos] - live.table[lv]) < 1e-6, name + '.jog',
                        'level %d (want ~%.0f), gain %.4f == table[%d] %.4f' % (lv, want, g[pos], lv, live.table[lv]))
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
