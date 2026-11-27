# Offline twin of tools/mem.py: reads rekordbox memory from a memrec recording's
# final.bin (a full copy of its private read/write memory) instead of the live
# process, so pointer chains can be walked without rekordbox running.
#
#   import sys; sys.path.insert(0, 'tools'); import memdump
#   m = memdump.Dump('work/rec/20261127-232537-replay')
#   iface = m.root('deck1.iface')            # addresses of the root objects of that run
#   ui = m.q(m.q(iface + 0x120) + 0x30)       # q / d / f / dbl / read / cstr like mem.py
#   print(m.cstr(m.q(ui + 0x130), 300), m.cls(ui))
#
#   py tools/memdump.py <rec> roots [filter]       list root objects (path, address, class)
#   py tools/memdump.py <rec> walk deck1.iface 0x120 0x30 0x130   follow a chain, print each hop
#
# Only private RW memory is in the dump: pointers into rekordbox.exe (vtables,
# globals) or into mapped files read as None. Class names come from roots.json
# (the root map memrec took at the end of the session, same moment as final.bin).
import bisect, json, os, struct, sys

import numpy as np


class Dump:
    def __init__(self, rec):
        self.rec = rec
        fb, fj = os.path.join(rec, 'final.bin'), os.path.join(rec, 'final.json')
        if not os.path.exists(fb):
            raise FileNotFoundError('%s has no final.bin (deleted after R4, or the session did not finish)' % rec)
        self.mm = np.memmap(fb, np.uint8, 'r')
        self.regions = sorted(tuple(r) for r in json.load(open(fj)))  # (base, size, fileoff)
        self.bases = [r[0] for r in self.regions]
        rp = os.path.join(rec, 'roots.json')
        self.roots = json.load(open(rp)) if os.path.exists(rp) else []
        self.by_addr = {e['addr']: e for e in self.roots}
        self.by_path = {e['path']: e['addr'] for e in self.roots}

    def read(self, addr, n):
        """Bytes at addr, or None if the range is not (entirely) inside one dumped region."""
        if not addr:
            return None
        i = bisect.bisect_right(self.bases, addr) - 1
        if i < 0:
            return None
        base, size, off = self.regions[i]
        if addr + n > base + size:
            return None
        o = off + addr - base
        return bytes(self.mm[o:o + n])

    def _u(self, a, fmt, n):
        b = self.read(a, n)
        return struct.unpack(fmt, b)[0] if b else None

    def q(self, a):
        return self._u(a, '<Q', 8)

    def d(self, a):
        return self._u(a, '<i', 4)

    def f(self, a):
        return self._u(a, '<f', 4)

    def dbl(self, a):
        return self._u(a, '<d', 8)

    def cstr(self, a, n=128):
        b = None
        while n >= 8 and b is None:  # strings near a region end: shrink until readable
            b = self.read(a, n)
            n //= 2
        return b.split(b'\0')[0].decode('utf-8', 'replace') if b else None

    def wstr(self, a, n=256):
        b = self.read(a, n)
        return b.decode('utf-16-le', 'replace').split('\0')[0] if b else None

    def root(self, path):
        if path not in self.by_path:
            raise KeyError('no root %r in roots.json (try: py tools/memdump.py %s roots %s)' % (path, self.rec, path.split('.')[0]))
        return self.by_path[path]

    def cls(self, addr):
        """Class of the root-map object starting at addr, else of the nearest one below it (+offset)."""
        if addr in self.by_addr:
            return self.by_addr[addr].get('cls')
        best = max((e for e in self.roots if e['addr'] <= addr < e['addr'] + e['size']),
                   key=lambda e: e['addr'], default=None)
        return '%s +%#x' % (best.get('cls'), addr - best['addr']) if best else None


def main():
    if len(sys.argv) < 3:
        print(__doc__ if False else open(__file__).read().split('\nimport ')[0])
        return 1
    m = Dump(sys.argv[1])
    cmd = sys.argv[2]
    if cmd == 'roots':
        flt = sys.argv[3] if len(sys.argv) > 3 else ''
        for e in m.roots:
            if flt in e['path'] and e['path'].count('->') == 0:
                print('%#x %-40s %s' % (e['addr'], e['path'], e.get('cls')))
        return 0
    if cmd == 'walk':
        a = m.root(sys.argv[3])
        print('%-28s %#x  %s' % (sys.argv[3], a, m.cls(a)))
        for off in sys.argv[4:]:
            p = a + int(off, 0)
            a = m.q(p)
            print('  [+%-6s] -> %s  %s' % (off, '%#x' % a if a else None, m.cls(a) if a else ''))
            if not a:
                break
        if a:
            print('  as text: %r' % m.cstr(a, 200))
        return 0
    print('unknown command', cmd)
    return 1


if __name__ == '__main__':
    sys.exit(main())
