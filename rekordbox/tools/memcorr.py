# Analyses a tools/memrec.py recording: which memory fields follow which control.
#   py tools/memcorr.py work/rec/<stamp> [--top 8] [--control deck1.fader] [--ptrscan] [--loose]
# Offline: needs no rekordbox. Plan: ../.hermes/plans/2026-11-27_memory-recording.md
#
# A field passes when, for its control, it
#  1. decodes as f32 / f64 / i32 / u8 with finite values (floats),
#  2. is constant within every hold (3 reads),
#  3. changes between every two consecutive holds with different labels, and holds
#     with the same label give the same value (extremes 2 % of the range, middle 10 %),
#  4. orders like the positions (MIN < MID < MAX, or all reversed),
#  5. stays constant while every other control moves (quiet_exempt controls, e.g.
#     a track load, are only counted, not filtered).
# Ranking: inside 0..1 first (unless --loose), then type (f32, f64, i32, u8; u8
# first for on/off controls), then reachable from a root object, then address.
import argparse, json, os, sys
import numpy as np
np.seterr(all="ignore")  # garbage bit patterns decode to NaN/inf; the filters drop them

LANES = [('f32', 0), ('f32', 4), ('f64', 0), ('i32', 0), ('i32', 4)] + [('u8', k) for k in range(8)]


def decode(v, typ, off):
    if typ == 'f64':
        return v.view(np.float64).astype(np.float64)
    if typ in ('f32', 'i32'):
        d = ((v >> np.uint64(8 * off)) & np.uint64(0xffffffff)).astype(np.uint32)
        return d.view(np.float32).astype(np.float64) if typ == 'f32' else d.view(np.int32).astype(np.float64)
    return ((v >> np.uint64(8 * off)) & np.uint64(0xff)).astype(np.float64)


def load(rec):
    script = json.load(open(os.path.join(rec, 'script.json')))
    snaps = json.load(open(os.path.join(rec, 'snaps.json')))
    roots = []
    rp = os.path.join(rec, 'roots.json')
    if os.path.exists(rp):
        roots = sorted(json.load(open(rp)), key=lambda e: e['addr'])
    return script, snaps, roots


def chain_of(roots, starts, addr):
    """Shortest root path whose object window contains addr: 'path +off'."""
    if not roots:
        return None
    i = int(np.searchsorted(starts, addr, 'right'))
    # the object starting closest below addr is the most likely owner (fields sit
    # inside their object); a shorter path only breaks ties between equal starts
    best = None
    for e in roots[max(0, i - 64):i]:
        if e['addr'] <= addr < e['addr'] + e['size']:
            cand = (addr - e['addr'], e['path'].count('->'),
                    '%s +%#x%s' % (e['path'], addr - e['addr'], ' [%s]' % e['cls'] if e.get('cls') else ''))
            best = min(best, cand) if best else cand
    return best[2] if best else None


def analyse(rec, loose=False, only=None, quiet=True):
    script, snaps, roots = load(rec)
    starts = np.array([e['addr'] for e in roots], np.uint64) if roots else None
    ctl = {c['name']: c for c in script}
    exempt = {c['name'] for c in script if c.get('quiet_exempt')}
    last_attempt = {}
    for s in snaps:
        last_attempt[s['control']] = max(last_attempt.get(s['control'], 0), s['attempt'])
    result = {}
    for c in script:
        name = c['name']
        f = os.path.join(rec, 'cand_%s.npz' % name)
        if c['kind'] == 'noise' or (only and name != only) or not os.path.exists(f):
            continue
        z = np.load(f)
        addrs, sidx, vals, ok = z['addrs'], z['snaps'], z['vals'], z['ok']
        meta = [snaps[i] for i in sidx]
        own = [k for k, m in enumerate(meta) if m['control'] == name and m['attempt'] == last_attempt[name]]
        other = [k for k, m in enumerate(meta) if m['control'] != name and m['control'] not in exempt]
        exem = [k for k, m in enumerate(meta) if m['control'] in exempt and m['control'] != name]
        holds = {}
        for k in own:
            holds.setdefault(meta[k]['hold'], []).append(k)
        hold_ids = sorted(holds)
        hdef = c['holds']
        labels = [hdef[h]['label'] for h in hold_ids]
        pos = [hdef[h]['pos'] for h in hold_ids]
        okall = ok[own + other].all(0) if len(addrs) else np.zeros(0, bool)
        rows = []
        log = ['%s: %d candidates, %d holds %s' % (name, len(addrs), len(hold_ids), labels)]
        for typ, off in LANES:
            X = decode(vals, typ, off)
            m = okall.copy()
            if typ in ('f32', 'f64'):
                m &= np.isfinite(X[own + other]).all(0) & (np.abs(X[own + other]) < 1e7).all(0)
            m0 = int(m.sum())
            hv = np.stack([X[holds[h]].mean(0) for h in hold_ids])
            for h in hold_ids:
                Xh = X[holds[h]]
                m &= (Xh.max(0) - Xh.min(0)) <= 1e-6 * np.maximum(1, np.abs(Xh).max(0))
            m1 = int(m.sum())
            rng = np.abs(hv.max(0) - hv.min(0))
            m &= rng > 0
            for a in range(1, len(hold_ids)):
                if labels[a] != labels[a - 1]:
                    m &= np.abs(hv[a] - hv[a - 1]) > 1e-9 * np.maximum(1, rng)
            for a in range(len(hold_ids)):
                for b in range(a):
                    if labels[a] == labels[b]:
                        tol = 0.10 if pos[a] not in (0.0, 1.0, None) else 0.02
                        m &= np.abs(hv[a] - hv[b]) <= tol * rng
            m2 = int(m.sum())
            if c['kind'] in ('continuous', 'binary'):
                p = np.array(pos, float)
                i1, i0 = int(np.argmax(p)), int(np.argmin(p))
                s = np.sign(hv[i1] - hv[i0])
                m &= s != 0
                for a in range(len(p)):
                    for b in range(len(p)):
                        if p[a] > p[b]:
                            m &= s * (hv[a] - hv[b]) > 0
            m3 = int(m.sum())
            lastv = hv[-1]
            quiet_bad = np.zeros(len(addrs), int)
            if other:
                quiet_bad = (np.abs(X[other] - lastv) > 1e-6 * np.maximum(1, np.abs(lastv))).sum(0)
                m &= quiet_bad == 0
            m4 = int(m.sum())
            log.append('  %s+%d: decodable %d, still-in-hold %d, changes-with-labels %d, ordered %d, quiet-elsewhere %d'
                       % (typ, off, m0, m1, m2, m3, m4))
            for j in np.flatnonzero(m):
                a = int(addrs[j]) + off
                in01 = bool(((hv[:, j] >= -1e-6) & (hv[:, j] <= 1 + 1e-6)).all())
                exb = int((np.abs(X[exem, j] - lastv[j]) > 1e-6 * max(1, abs(lastv[j]))).sum()) if exem else 0
                rows.append(dict(addr=a, type=typ, holds=[float(x) for x in hv[:, j]], in01=in01,
                                 changes=int(sum(1 for q in range(1, len(hold_ids)) if abs(hv[q, j] - hv[q - 1, j]) > 0)),
                                 exempt_moves=exb, chain=chain_of(roots, starts, a) if roots else None))
        prio = {'binary': ['u8', 'i32', 'f32', 'f64'], 'categorical': ['u8', 'i32', 'f32', 'f64']}.get(
            c['kind'], ['f32', 'f64', 'i32', 'u8'])
        rows.sort(key=lambda r: ((not r['in01']) and not loose, prio.index(r['type']), r['chain'] is None, r['addr']))
        # the same address under several types: keep the best-ranked one
        seen, uniq = set(), []
        for r in rows:
            if r['addr'] not in seen:
                seen.add(r['addr'])
                uniq.append(r)
        result[name] = uniq
        if not quiet:
            print('\n'.join(log))
    return result


def ptrscan(rec, targets, window=0x1000):
    """Holders of pointers into [t - window, t] in final.bin, and their root chains."""
    fb, fj = os.path.join(rec, 'final.bin'), os.path.join(rec, 'final.json')
    if not os.path.exists(fb):
        print('no final.bin in', rec)
        return {}
    _, _, roots = load(rec)
    starts = np.array([e['addr'] for e in roots], np.uint64) if roots else None
    mm = np.memmap(fb, np.uint8, 'r')
    t = np.array(sorted(targets), np.uint64)
    lo = t - np.uint64(window)
    out = {int(x): [] for x in t}
    for base, size, foff in json.load(open(fj)):
        for o in range(0, size, 1 << 24):
            n = min(1 << 24, size - o) & ~7
            v = mm[foff + o: foff + o + n].view(np.uint64)
            i = np.searchsorted(lo, v, 'right') - 1
            hit = np.flatnonzero((i >= 0) & (v <= t[np.clip(i, 0, len(t) - 1)]))
            for h in hit[:2000]:
                tgt = int(t[i[h]])
                holder = base + o + int(h) * 8
                out[tgt].append((holder, int(v[h]), chain_of(roots, starts, holder) if roots else None))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('rec')
    ap.add_argument('--top', type=int, default=8)
    ap.add_argument('--control')
    ap.add_argument('--loose', action='store_true', help='do not prefer values inside 0..1')
    ap.add_argument('--ptrscan', action='store_true', help='reverse pointer search for unreached top candidates')
    a = ap.parse_args()
    res = analyse(a.rec, a.loose, a.control, quiet=False)
    unreached = []
    for name, rows in res.items():
        print('\n== %s: %d pass' % (name, len(rows)))
        for r in rows[:a.top]:
            print('  %#x %-3s holds %s changes %d%s  %s' % (
                r['addr'], r['type'], ' '.join('%.4g' % x for x in r['holds']), r['changes'],
                ' (moves during exempt steps: %d)' % r['exempt_moves'] if r['exempt_moves'] else '',
                r['chain'] or 'NO CHAIN'))
            if not r['chain']:
                unreached.append(r['addr'])
    if a.ptrscan and unreached:
        print('\n== reverse pointer search (final.bin)')
        for tgt, hits in ptrscan(a.rec, unreached).items():
            print('  %#x: %d holders' % (tgt, len(hits)))
            for holder, v, ch in sorted(hits, key=lambda x: x[2] is None)[:6]:
                print('    [%#x] = %#x (+%#x)  %s' % (holder, v, tgt - v, ch or 'no chain'))


if __name__ == '__main__':
    main()
