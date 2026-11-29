# Show every write to a global with surrounding code, resolving vtable/string leas to names.
import sys, re
sys.path.insert(0, 'tools')
from rb import *
from glob2 import rtti_of_vtable

def annotate(i):
    m = re.search(r'\[rip \+ (0x[0-9a-f]+)\]', i.op_str)
    s = f"{i.address - BASE:x}: {i.mnemonic} {i.op_str}"
    if m:
        t = i.address - BASE + i.size + int(m.group(1), 16)
        n = rtti_of_vtable(t)
        if n: s += '   ; vtable ' + n
        elif 0 < t < len(img):
            c = cstr(t, 60)
            if len(c) > 4 and c.isprintable(): s += '   ; "' + c + '"'
            else: s += f'   ; [{t:x}]'
    if i.mnemonic == 'call' and i.op_str.startswith('0x'):
        s += '   ; fn ' + hex(int(i.op_str, 16) - BASE)
    return s

for g in [int(x, 16) for x in sys.argv[1:]]:
    print('=' * 10, hex(g))
    for x in xrefs(g):
        f = func_of(x)
        if not f: continue
        ins = list(md.disasm(img[f[0]:f[1]], BASE + f[0]))
        k = [n for n, i in enumerate(ins) if i.address - BASE <= x < i.address - BASE + i.size]
        if not k: continue
        k = k[0]
        if not (ins[k].mnemonic == 'mov' and ins[k].op_str.startswith('qword ptr [rip')): continue
        print('-- write in', hex(f[0]))
        for i in ins[max(0, k - 12):k + 2]: print('   ', annotate(i))
