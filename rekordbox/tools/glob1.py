# Describe a global variable: instructions that touch it, plus vtables/strings used nearby.
import sys, re
sys.path.insert(0, 'tools')
from rb import *

def ins_at(x):
    for back in range(1, 6):
        for i in md.disasm(img[x - back:x + 12], BASE + x - back):
            if i.address - BASE <= x < i.address - BASE + i.size and i.address - BASE == x - back:
                return i
            break
    return None

def rtti_of_vtable(v):
    try:
        col = u64(v - 8) - BASE
        if u32(col) == 1:
            return cstr(u32(col + 12) + 0x10)
    except Exception:
        pass
    return None

def lea_targets(a, b):
    out = []
    for i in md.disasm(img[a:b], BASE + a):
        m = re.search(r'\[rip \+ (0x[0-9a-f]+)\]', i.op_str)
        if m:
            t = i.address - BASE + i.size + int(m.group(1), 16)
            out.append((i, t))
    return out

for g in [int(x, 16) for x in sys.argv[1:]]:
    print('=' * 20, hex(g))
    for x in xrefs(g):
        i = ins_at(x)
        f = func_of(x)
        print('  ', f"{i.mnemonic} {i.op_str}" if i else '?', 'in', hex(f[0]) if f else None)
        if i and i.mnemonic == 'mov' and i.op_str.startswith('qword ptr [rip') and f:
            names = set()
            for j, t in lea_targets(f[0], f[1]):
                n = rtti_of_vtable(t)
                if n: names.add(n)
                s = cstr(t, 80) if 0 < t < len(img) else ''
                if len(s) > 6 and s.isprintable() and j.mnemonic == 'lea': names.add('"' + s + '"')
            print('      writer uses:', sorted(names)[:12])
