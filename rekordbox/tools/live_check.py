# Live verification of StemMixer's deck-state publisher against a running
# rekordbox, driven only by the MIDI replay pipe (no mouse, no memory writes).
# Windows and macOS (replay socket, POSIX deck state; python3 tools/live_check.py).
#
#   py tools/live_check.py             run all checks (rekordbox + StemMixer running,
#                                      [Midi] Replay=1, DDJ-FLX4 plugged in)
#   py tools/live_check.py --dry-run   print the steps and their MIDI, touch nothing
#
# Exit 0 only if every check PASSes. Output also goes to work/live/check-<time>.txt.
# Checks: tracks on deck 1/2 (loaded by MIDI Load if missing) and their content
# IDs against master.db; play/pause deck 1 (playing flag, position grows only
# while playing, BPM > 0); every published mixer value (fader, trim, EQ hi/mid/low
# per deck, crossfader) follows MAX / MIN / MID replayed by MIDI; tempo slider
# deck 1/2 moves pitchPercent. CFX is not published (DeckState leaves it invalid)
# and is not checked. Controls end at faders MAX, knobs and tempo MID.
import argparse, os, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import replay as memrec  # shared MIDI helpers (Windows + macOS)
from deckstate import open_view, read_block, mapping_name
from deckstate_mock import header

LINES = []


def out(s=''):
    print(s, flush=True)
    LINES.append(s)


class Checks:
    def __init__(self):
        self.n_pass = self.n_fail = 0

    def check(self, ok, name, detail):
        out('%s %-28s %s' % ('PASS' if ok else 'FAIL', name, detail))
        if ok:
            self.n_pass += 1
        else:
            self.n_fail += 1
        return ok


def content_rows(ids):
    """djmdContent rows (ID -> FolderPath, Title) from master.db via pyrekordbox."""
    import logging, warnings
    warnings.filterwarnings('ignore')
    logging.disable(logging.WARNING)
    # tools/glob.py would shadow the stdlib glob that pyrekordbox's imports need
    # (construct -> pdb -> glob on Python 3.15): import it without tools/ on the path
    here = os.path.dirname(os.path.abspath(__file__))
    saved = sys.path[:]
    sys.path[:] = [p for p in sys.path if os.path.abspath(p or '.') != here]
    if getattr(sys.modules.get('glob'), '__file__', '').startswith(here):
        del sys.modules['glob']
    try:
        from pyrekordbox import MasterDatabase
    finally:
        sys.path[:] = saved
    db = MasterDatabase()
    res = {}
    for i in ids:
        c = db.get_content(ID=str(i))
        res[i] = (c.FolderPath, c.Title) if c else None
    return res


def load_buttons(csv):
    """Load-to-deck presses. The csv's Load row has no input column; its deck
    columns hold the full message per deck (9646 = deck 1, 9647 = deck 2)."""
    for line in open(csv, encoding='utf-8', errors='replace'):
        f = line.rstrip('\n').split(',')
        if len(f) > 5 and f[1] == 'Load' and not f[3]:
            return [memrec.press(int(c[:2], 16), int(c[2:], 16)) if len(c) == 4 else None for c in f[4:6]]
    return [None, None]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--prepare', action='store_true', help='only load tracks on deck 1/2 (if empty) and start deck 1 playing')
    ap.add_argument('--stop', action='store_true', help='only pause deck 1 if it plays')
    a = ap.parse_args()
    _, _, magic, ver, bits = header()
    B = bits
    io = memrec.csv_inputs(memrec.flx4_csv())

    def st_cc(fn, deck=0):
        return io[fn][deck]

    controls = []  # (name, deck index or None, field getter, csv function, deck column)
    for d in range(2):
        controls += [('deck%d.fader' % (d + 1), d, 'fader', B['kDsValidFader'], 'ChannelFader'),
                     ('deck%d.trim' % (d + 1), d, 'trim', B['kDsValidTrim'], 'Gain'),
                     ('deck%d.eqHi' % (d + 1), d, 'eqHi', B['kDsValidEqHi'], 'EQHigh'),
                     ('deck%d.eqMid' % (d + 1), d, 'eqMid', B['kDsValidEqMid'], 'EQMid'),
                     ('deck%d.eqLow' % (d + 1), d, 'eqLow', B['kDsValidEqLow'], 'EQLow'),
                     # one CSV function per channel, not per deck column
                     ('deck%d.cfx' % (d + 1), d, 'cfx', B['kDsValidCfx'], 'CFXParameterCH%d' % (d + 1))]
    controls.append(('crossfader', None, 'crossfader', B['kDsValidCrossfader'], 'CrossFader'))
    play = memrec.press(*st_cc('PlayPause', 0))
    load = load_buttons(memrec.flx4_csv())

    if a.dry_run:
        out('load deck 1/2 if empty: %s' % load)
        out('play/pause deck 1: %s' % play)
        for name, d, f, bit, fn in controls:
            st, cc = io[fn][min(d or 0, len(io[fn]) - 1)]
            out('%-14s %s' % (name, ' / '.join(' | '.join(memrec.hires_msgs(st, cc, v)) for v in (1.0, 0.0, 0.5))))
        for d in range(2):
            st, cc = st_cc('TempoSlider', d)
            out('deck%d.tempo   %s' % (d + 1, ' / '.join(' | '.join(memrec.hires_msgs(st, cc, v)) for v in (1.0, 0.0, 0.5))))
        return 0

    C = Checks()
    view, err = open_view()
    if not C.check(view is not None, 'mapping', '%s %s' % (mapping_name(), 'open' if view else 'missing (%d)' % err)):
        return finish(C)
    snap = read_block(view)
    if not C.check(snap and snap.magic == magic and snap.version == ver and snap.deckCount >= 2, 'header',
                   'magic %#x version %d deckCount %d' % (snap.magic, snap.version, snap.deckCount) if snap else 'no snapshot'):
        return finish(C)
    pipe = memrec.PipeMover()

    def send(msgs, wait=0.35):
        for m in msgs:
            pipe.f.write(m + '\n')
            time.sleep(0.03)
        time.sleep(wait)

    def deck(i):
        return read_block(view).deck[i]

    # --- tracks
    for i in range(2):
        if not deck(i).valid & B['kDsValidContentId'] and load[i]:
            # right after start nothing is selected in the browser and Load does
            # nothing: turn the browse encoder one step first (selects a row)
            browse = '%02X %02X 01' % io['Browse'][0]
            out('deck %d has no track: MIDI %s, Load %s' % (i + 1, browse, load[i]))
            send([browse], 0.5)
            send(load[i], 0.2)
            t0 = time.time()
            while time.time() - t0 < 20 and not deck(i).valid & B['kDsValidContentId']:
                time.sleep(0.25)
    if a.stop or a.prepare:
        if a.prepare and not deck(0).playing:
            send(play, 1.0)
        if a.stop and deck(0).playing:
            send(play, 1.0)
        for i in range(2):
            d = deck(i)
            out('deck %d: content id %s, playing %d, position %.2f s' % (i + 1, d.contentId or '-', d.playing, d.positionSec))
        pipe.close()
        return 0
    ids = {i: deck(i).contentId for i in range(2) if deck(i).valid & B['kDsValidContentId']}
    rows = content_rows(set(ids.values())) if ids else {}
    for i in range(2):
        cid = ids.get(i)
        row = rows.get(cid)
        C.check(bool(cid) and row is not None, 'deck%d.contentId' % (i + 1),
                '%s -> %s' % (cid, '%s (%s)' % (row[1], row[0]) if row else 'no master.db row' if cid else 'not published'))

    # --- play / pause deck 1
    d0 = deck(0)
    if d0.playing:
        send(play, 0.5)  # start from paused
    p0 = deck(0).positionSec
    send(play, 0.3)
    t1, a1 = time.time(), deck(0)
    time.sleep(2.0)
    t2, a2 = time.time(), deck(0)
    rate = (a2.positionSec - a1.positionSec) / (t2 - t1)
    C.check(a2.playing == 1 and 0.8 < rate < 1.25, 'deck1.play',
            'playing %d, position %.2f -> %.2f s (%.2f s/s)' % (a2.playing, a1.positionSec, a2.positionSec, rate))
    C.check(a2.valid & B['kDsValidBpm'] and a2.bpm > 0, 'deck1.bpm', '%.3f' % a2.bpm)
    send(play, 0.4)
    b1 = deck(0)
    time.sleep(1.0)
    b2 = deck(0)
    C.check(b2.playing == 0 and abs(b2.positionSec - b1.positionSec) < 0.01, 'deck1.pause',
            'playing %d, position %.2f -> %.2f s (start was %.2f)' % (b2.playing, b1.positionSec, b2.positionSec, p0))

    # --- mixer values follow MAX / MIN / MID
    for name, d, field, bit, fn in controls:
        st, cc = io[fn][min(d or 0, len(io[fn]) - 1)]
        vals = []
        for v in (1.0, 0.0, 0.5):
            send(memrec.hires_msgs(st, cc, v))
            s = read_block(view)
            obj, valid = (s, s.validGlobal) if d is None else (s.deck[d], s.deck[d].valid)
            vals.append(getattr(obj, field) if valid & bit else None)
        if name.endswith('fader') and name != 'crossfader':
            send(memrec.hires_msgs(st, cc, 1.0))  # faders end up
        mx, mn, md = vals
        ok = None not in vals and mx != mn and (mx > md > mn or mx < md < mn)
        C.check(ok, name, 'MAX %s  MIN %s  MID %s' % tuple('-' if x is None else '%.4f' % x for x in vals))

    # --- tempo sliders move pitchPercent
    for i in range(2):
        st, cc = st_cc('TempoSlider', i)
        vals = []
        for v in (1.0, 0.0, 0.5):
            send(memrec.hires_msgs(st, cc, v), 0.5)
            dd = deck(i)
            vals.append(dd.pitchPercent if dd.valid & B['kDsValidPitch'] else None)
        top, bot, mid = vals
        ok = None not in vals and top != bot and min(top, bot) <= mid <= max(top, bot) and abs(mid) < 0.5
        C.check(ok, 'deck%d.tempo' % (i + 1), 'top %s  bottom %s  centre %s %%' % tuple('-' if x is None else '%.3f' % x for x in vals))

    pipe.close()
    return finish(C)


def finish(C):
    out('summary: %d PASS, %d FAIL' % (C.n_pass, C.n_fail))
    os.makedirs(os.path.join('work', 'live'), exist_ok=True)
    path = os.path.join('work', 'live', time.strftime('check-%Y%m%d-%H%M%S.txt'))
    open(path, 'w', encoding='utf-8').write('\n'.join(LINES) + '\n')
    print('written', path)
    return 0 if C.n_fail == 0 and C.n_pass > 0 else 1


if __name__ == '__main__':
    sys.exit(main())
