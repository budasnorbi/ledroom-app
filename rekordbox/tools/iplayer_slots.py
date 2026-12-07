# Dump of the IPlayer vtable (kRvaPlayerIfaceVtbl in the newest src/offsets/rb_<version>.h): per slot the
# target RVA, direct call count (call_refs) and first 4 instructions, marking the
# trivial field getters: movsd/mov/movzx/mov-rax from [rcx+X] then ret, or one
# indirection (mov rax,[rcx+Y]; movsd xmm0|movzx eax,[rax+X]; ret) - B2-B4
# candidates in ../.hermes/plans/2026-11-27_reader-on-stemmixer.md.
# Full report -> work/iplayer_slots.txt; stdout gets the summary and getter lines.
# Usage (from repo root): py tools/iplayer_slots.py
import os, re, sys
sys.path.insert(0, 'tools')
import rb

MAX_SLOTS = 512
MEM = re.compile(r'(?:\w+ ptr )?\[(rcx|rax)(?: ([+-]) (0x[0-9a-f]+))?\]\Z')

def memop(ops):
    """'qword ptr [rcx + 0x40]' -> ('rcx', 0x40); None if the operand is more complex."""
    m = MEM.fullmatch(ops.strip())
    if not m: return None
    return m.group(1), (int(m.group(3), 16) if m.group(3) else 0) * (1 if m.group(2) != '-' else -1)

def insns(rva, n=4):
    """First n instructions at rva as (rva, mnemonic, operands); stop after ret/jmp,
    which also keeps the getter patterns' ret in a known position."""
    out = []
    for line in rb.dis(rva, rva + 64, maxn=n).splitlines():
        addr, rest = line.split(': ', 1)
        parts = rest.split(' ', 1)
        out.append((int(addr, 16) - rb.BASE, parts[0], parts[1].strip() if len(parts) > 1 else ''))
        if out[-1][1] in ('ret', 'jmp'): break
    return out

def ops(ins):
    return [x.strip() for x in ins[2].split(',')] if ins[2] else []

def getter(is_):
    """The trivial-getter patterns of plan B1 -> a description, else None. The
    two 'ptr'/'indirect byte' shapes are additions: the 7.2.20 IPlayer vtable has
    no direct [rcx+X] scalar getters at all, every field access is one hop away
    (see the B1 evidence in the plan)."""
    if len(is_) >= 2 and is_[1][1] == 'ret':
        o = ops(is_[0]); m = memop(o[1]) if len(o) == 2 else None
        if m and m[0] == 'rcx':
            if is_[0][1] == 'movsd' and o[0] == 'xmm0': return 'GETTER double [rcx%+#x]' % m[1]
            if is_[0][1] == 'mov' and o[0] == 'eax': return 'GETTER uint32 [rcx%+#x]' % m[1]
            if is_[0][1] == 'movzx' and o[0] == 'eax' and 'byte' in is_[0][2]: return 'GETTER byte [rcx%+#x]' % m[1]
            if is_[0][1] == 'mov' and o[0] == 'rax': return 'GETTER ptr [rcx%+#x]' % m[1]
    if len(is_) >= 3 and is_[2][1] == 'ret':
        a = ops(is_[0]); b = ops(is_[1])
        ma = memop(a[1]) if len(a) == 2 else None
        mb = memop(b[1]) if len(b) == 2 else None
        if ma and ma[0] == 'rcx' and is_[0][1] == 'mov' and a and a[0] == 'rax':
            if is_[1][1] == 'movsd' and b and b[0] == 'xmm0' and mb and mb[0] == 'rax':
                return 'GETTER double [[rcx%+#x]+%#x]' % (ma[1], mb[1])
            if is_[1][1] == 'movzx' and b and b[0] == 'eax' and mb and mb[0] == 'rax' and 'byte' in is_[1][2]:
                return 'GETTER byte [[rcx%+#x]+%#x]' % (ma[1], mb[1])
    return None

import offtables; src = offtables.source()
VT = int(re.search(r'kRvaPlayerIfaceVtbl\s*=\s*(0x[0-9a-fA-F]+)', src).group(1), 16)
owner = rb.vt_owner(VT)

rep = ['IPlayer vtable %#x  exe %s (%x bytes)  owner %s' % (
    VT, rb.EXE, os.path.getsize(rb.EXE), owner[2] if owner else '?')]
getters = []
n = 0
for i in range(MAX_SLOTS):
    q = rb.u64(VT + 8 * i)
    t = q - rb.BASE
    if not (rb.BASE + rb.TS <= q < rb.BASE + rb.TE):
        what = 'next COL (RTTI)' if 0 < t < len(rb.img) - 4 and rb.u32(t) == 1 else 'non-code pointer'
        rep.append('slot %d: %s -> %#x, vtable ends after %d slots' % (i, what, t, n))
        break
    is_ = insns(t)
    gi = getter(is_)
    calls = len(rb.call_refs(t))
    rep.append('slot %-4d rva %#-10x calls %-5d%s' % (i, t, calls, '  ' + gi if gi else ''))
    for a, m_, o in is_:
        rep.append(('    %#x: %s %s' % (a, m_, o)).rstrip())
    if gi: getters.append('slot %d rva %#x calls %d  %s' % (i, t, calls, gi))
    n += 1

os.makedirs('work', exist_ok=True)
open('work/iplayer_slots.txt', 'w', encoding='utf-8').write('\n'.join(rep) + '\n')
print(rep[0])
print(rep[-1])
print('trivial getters (%d):' % len(getters))
for g in getters: print(' ', g)
print('full report: work/iplayer_slots.txt')
