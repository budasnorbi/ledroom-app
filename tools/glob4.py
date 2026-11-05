# Who uses a global array: list functions touching G (any width) and the class names / strings they reference.
import sys, re
sys.path.insert(0, 'tools')
from rb import *
from glob2 import rtti_of_vtable, refs_in

for g in [int(x, 16) for x in sys.argv[1:]]:
    fs = set()
    for off in range(-0x10, 0x20, 4):
        for x in xrefs(g + off):
            f = func_of(x)
            if f: fs.add(f[0])
    print('=' * 10, hex(g), 'functions:', len(fs))
    for f in sorted(fs)[:12]:
        callers = call_refs(f)
        cn = set()
        for c in callers[:6]:
            cf = func_of(c)
            if cf: cn |= {n for n in refs_in(cf[0]) if n.startswith('.?A') or n.startswith('"')}
        own = sorted(n for n in refs_in(f) if n.startswith('.?A') or n.startswith('"'))[:6]
        print('  ', hex(f), 'own:', own, '| callers(%d):' % len(callers), sorted(cn)[:8])
