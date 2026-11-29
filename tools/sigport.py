# Signature port: re-finds every kRva* of the previous rekordbox version in the
# current exe without any judgement call, as an independent second clue
# (AGENTS.md evidence rule 3) next to whatever the analyst/agent derived.
#
#   py tools/sigport.py                 # all kRva*, compared with src/offsets.h
#   py tools/sigport.py kRvaTileInit    # only these names (suggestion for a port step)
#   py tools/sigport.py --json
#
#   py tools/sigport.py --old-table 7.2.20 --new-table 7.2.19   # between two tables
#
# Default: old values = the newest table at git ref OLD_OFFSETS_REF (default:
# main; its src/offsets.h if that ref predates src/offsets/), old exe OLD_RB_EXE,
# compared with the newest table and RB_EXE.
# --old-table/--new-table: values from src/offsets/rb_<version>.h, exes from
# RB_EXE_<version> (tools/offtables.py). A kAbsent value of the new table is
# TODO when the signature finds it: a suggestion that still needs evidence.
#
# Code RVAs: the old function's bytes with RIP-relative displacements and
# relative branch targets masked out, grown from 32 bytes until exactly one
# place in the new .text matches. Mid-function sites use a window around the
# site. Data RVAs (vtables, globals, tables, IAT slots): the old code sites
# that reference them are ported the same way, and the RIP target of the
# matching new instruction is read back; the targets are voted.
#
# Status per name:
#   AGREE   signature result == offsets.h
#   DIFFER  signature result != offsets.h, and offsets.h was already changed
#           from the old value -> one of the two is wrong, find out which
#   TODO    offsets.h still holds the old value and the signature found another
#   UNSURE  no unique match, or a match whose function is < 90 % the same as
#           the old one (sig column still shows it); use other evidence
# Exit 1 if any DIFFER, else 0.
import argparse, json, os, re, subprocess, sys
from collections import Counter
sys.path.insert(0, 'tools')
from dotenv_lite import env
from exeimg import Img
import offtables

MAX_SIG = 1024   # bytes; a function that is still not unique after this is UNSURE
MAX_REFS = 12    # code sites voted per data RVA
MAX_CANDIDATES = 4000


def kvas(src):
    src = re.sub(r'//[^\n]*', '', src)
    return {m.group(1): int(m.group(2), 16) for m in re.finditer(r'\b(kRva\w+)\s*=\s*0x([0-9a-fA-F]+)', src)}


def masked_find(new, sig, mask, limit=MAX_CANDIDATES):
    """All .text rvas in `new` where sig matches on the unmasked bytes."""
    # anchor = longest run of kept bytes, searched with bytes.find
    best, cur, start = (0, 0), 0, 0
    for i, k in enumerate(mask + [False]):
        if k:
            if cur == 0: start = i
            cur += 1
        else:
            if cur > best[1] - best[0]: best = (start, start + cur)
            cur = 0
    a0, a1 = best
    if a1 - a0 < 4: return None  # nothing distinctive to search for
    anchor = bytes(sig[a0:a1])
    keep = [i for i, k in enumerate(mask) if k]
    text, out, pos = new.text, [], new.text.find(anchor)
    while pos != -1:
        s = pos - a0
        if 0 <= s and s + len(sig) <= len(text) and all(text[s + i] == sig[i] for i in keep):
            out.append(new.ts + s)
            if len(out) > limit: break
        pos = text.find(anchor, pos + 1)
    return out


def bounds(old, rva):
    f = old.func_of(rva)
    if f: return f
    # leaf without .pdata: from rva to the next int3 padding
    e = old.img.find(b'\xcc\xcc', rva, rva + MAX_SIG)
    return (rva, e if e != -1 else rva + MAX_SIG)


def old_sig(old, rva):
    fs, fe = bounds(old, rva)
    sig, mask, starts = bytearray(), [], []
    for i in old.insns(fs, fe):
        starts.append(len(sig))  # offsets from fs
        sig += i.bytes
        mask += Img.reloc_mask(i)
    starts.append(len(sig))
    return fs, sig, mask, starts


def similarity(new, nfs, sig, mask):
    """Share of the old function's kept bytes found at the same offsets from new start nfs."""
    keep = [i for i, k in enumerate(mask) if k]
    got = new.img[nfs:nfs + len(sig)]
    if len(got) < len(sig) or not keep: return 0.0
    return sum(got[i] == sig[i] for i in keep) / len(keep)


def port_code(old, new, rva, neighbours=True):
    """(new rva or None, reason, sure). sure = unique and the whole function still matches >= 90 %."""
    fs, sig, mask, starts = old_sig(old, rva)
    if not sig: return None, 'cannot disassemble old site', False
    off = rva - fs
    if off not in starts: return None, 'old rva is not an instruction boundary', False
    n = 32
    while True:
        # window of instructions around the site, as even as the function allows
        lo = max(0, min(off - n // 2, len(sig) - n))
        hi = min(len(sig), lo + n)
        lo = max(s for s in starts if s <= lo)
        hi = min(s for s in starts if s >= hi)
        hits = masked_find(new, sig[lo:hi], mask[lo:hi])
        if hits is not None and len(hits) == 1:
            got = hits[0] + (off - lo)
            sim = similarity(new, got - off, sig, mask)
            nf = new.func_of(got)
            starts_ok = old.func_of(rva) is None or (nf is not None and nf[0] == got - off)
            sure = sim >= 0.9 and starts_ok
            return got, 'unique %d B window, function %d%% same%s' % (
                hi - lo, sim * 100, '' if starts_ok else ', function start differs'), sure
        if hi - lo >= min(len(sig), MAX_SIG):
            if not hits: return None, 'no match (function changed)', False
            if neighbours and len(hits) <= MAX_CANDIDATES:
                got = place_by_neighbour(old, new, rva, set(h + (off - lo) for h in hits))
                if got: return got[0], '1 of %d identical copies, %s' % (len(hits), got[1]), True
            return None, '%d identical matches' % len(hits), False
        n *= 2


def place_by_neighbour(old, new, rva, cands, reach=8):
    """Identical small functions (forwarders, thunks): the copy whose distance to a
    uniquely ported neighbouring function is the same as in the old exe."""
    old.func_of(rva)  # loads .pdata
    pd = old._pdata
    i = int((pd[:, 0] <= rva).sum()) - 1
    for k in range(1, reach + 1):
        for j in (i - k, i + k):
            if not 0 <= j < len(pd): continue
            nb = int(pd[j][0])
            got, _, sure = port_code(old, new, nb, neighbours=False)
            if got is not None and sure and got + (rva - nb) in cands:
                return got + (rva - nb), 'placed by neighbour %#x -> %#x' % (nb, got)
    return None


def port_data(old, new, rva):
    refs = old.rip_refs().get(rva, [])
    votes, tried = Counter(), 0
    for modrm in refs:
        if tried >= MAX_REFS: break
        f = old.func_of(modrm)
        if not f: continue
        site = next((i for i in old.insns(*f)
                     if i.address - old.base < modrm < i.address - old.base + i.size
                     and Img.rip_target(i) == old.base + rva), None)
        if site is None: continue
        tried += 1
        n, _, sure = port_code(old, new, site.address - old.base)
        if n is None or not sure: continue
        ni = new.insn_at(n)
        t = ni and Img.rip_target(ni)
        if t is not None: votes[t - new.base] += 1
    if not votes: return None, 'no portable code reference (%d refs, %d tried)' % (len(refs), tried), False
    (best, k), = votes.most_common(1)
    if k * 2 <= sum(votes.values()): return None, 'refs disagree: %s' % dict(votes), False
    return best, '%d/%d code refs agree' % (k, tried), True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('names', nargs='*')
    ap.add_argument('--old-exe', default=env('OLD_RB_EXE'))
    ap.add_argument('--old-ref', default=env('OLD_OFFSETS_REF') or 'main')
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--old-table')
    ap.add_argument('--new-table')
    a = ap.parse_args()
    if a.old_table:
        a.old_exe = offtables.exe(a.old_table)
        old_src = offtables.source(a.old_table)
    else:
        newest = offtables.path().replace(os.sep, '/')
        r = subprocess.run(['git', 'show', a.old_ref + ':./' + newest], capture_output=True, text=True, encoding='utf-8')
        if r.returncode != 0:  # a ref from before the per-version tables
            r = subprocess.run(['git', 'show', a.old_ref + ':./src/offsets.h'], capture_output=True,
                               text=True, encoding='utf-8', check=True)
        old_src = r.stdout
    if not a.old_exe: sys.exit('set OLD_RB_EXE (or RB_EXE_<version> for --old-table) in .env')
    new_exe = offtables.exe(a.new_table)
    new_src = offtables.source(a.new_table)
    old_v = kvas(old_src)
    cur_v = kvas(new_src)
    gone = offtables.absent(new_src)
    old, new = Img(a.old_exe), Img(new_exe)

    rows, differ = [], 0
    for name in (a.names or sorted(set(cur_v) | {n for n in gone if n.startswith('kRva')})):
        o, c = old_v.get(name), cur_v.get(name)
        if o is None:
            rows.append(dict(name=name, status='UNSURE', old=None, sig=None, cur=c, why='not in old offsets.h'))
            continue
        sig, why, sure = (port_code if old.in_text(o) else port_data)(old, new, o)
        if sig is None: st = 'UNSURE'
        elif c is None and name in gone: st = 'TODO'  # kAbsent in the new table: a suggestion
        elif sig == c: st = 'AGREE'      # two clues agree, even if the signature alone is weak
        elif not sure: st = 'UNSURE'
        elif c == o: st = 'TODO'
        else: st = 'DIFFER'; differ += 1
        rows.append(dict(name=name, status=st, old=o, sig=sig, cur=c, why=why))

    if a.json:
        print(json.dumps(rows, indent=1))
    else:
        h = lambda x: '-' if x is None else hex(x)
        for r in rows:
            print('%-6s %-26s old %-10s sig %-10s offsets.h %-10s [%s]'
                  % (r['status'], r['name'], h(r['old']), h(r['sig']), h(r['cur']), r['why']))
        cnt = Counter(r['status'] for r in rows)
        print('sigport: ' + ', '.join('%s %d' % (s, cnt[s]) for s in ('AGREE', 'DIFFER', 'TODO', 'UNSURE')))
    sys.exit(1 if differ else 0)


if __name__ == '__main__':
    main()
