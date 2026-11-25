# Byte-pattern search in rekordbox.exe with function context.
# Usage (from repo root): py tools/pat.py "48 8b 89 f0 ..." ["more hex" ...]
import sys
sys.path.insert(0, 'tools')
from rb import *
for h in sys.argv[1:]:
    b = bytes.fromhex(h.replace(' ', ''))
    hits = []; i = img.find(b)
    while i != -1 and len(hits) < 20:
        hits.append(i); i = img.find(b, i + 1)
    print(h, '-> hits:', ['%x' % x for x in hits])
    for x in hits:
        f = func_of(x)
        print('   site %s func %s callers %d' % (
            hex(x), ('%x-%x' % f) if f else '?', len(call_refs(f[0])) if f else 0))
