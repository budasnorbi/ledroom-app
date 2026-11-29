# arm64 analysis of the macOS rekordbox binary (symbolized), for evidence quotes
# like "__ZN6rbxfrm...+0x24: ldr d0, [x19, #0x138]". Read-only, static.
#
#   work/venv/bin/python tools/rbmac.py dis '<demangled name substring>' [max_insns]
#   work/venv/bin/python tools/rbmac.py dis 0x10235c51c [max_insns]
#   work/venv/bin/python tools/rbmac.py callers 0x100d51bf0      every bl / b to it
#   work/venv/bin/python tools/rbmac.py sym '<substring>'        demangled symbols (address, name)
#
# The arm64 slice of REKORDBOX_APP (.env, default /Applications/rekordbox 7/
# rekordbox.app) and its demangled symbol list are cached in work/mac/ per
# version (lipo + nm + c++filt from the Xcode command line tools). Addresses are
# unslid VAs of that slice. Needs capstone, lief, numpy (work/venv).
import bisect, os, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
from dotenv_lite import env


def _paths():
    app = env('REKORDBOX_APP', '/Applications/rekordbox 7/rekordbox.app')
    exe = os.path.join(app, 'Contents', 'MacOS', 'rekordbox')
    ver = subprocess.run(['defaults', 'read', os.path.join(app, 'Contents', 'Info'), 'CFBundleShortVersionString'],
                         capture_output=True, text=True).stdout.strip() or 'unknown'
    d = os.path.join(ROOT, 'work', 'mac')
    os.makedirs(d, exist_ok=True)
    return exe, os.path.join(d, 'rb%s_arm64' % ver), os.path.join(d, 'nm%s_dem.txt' % ver), ver


def available():
    """True when the macOS rekordbox binary is on this machine."""
    return sys.platform == 'darwin' and os.path.exists(_paths()[0])


def load():
    """(syms, code, text_va, version): syms = sorted [(va, demangled, mangled)] of
    the code symbols, code = the arm64 __text bytes starting at text_va."""
    exe, thin, nmfile, ver = _paths()
    rawfile = nmfile.replace('_dem.txt', '_raw.txt')
    if not os.path.exists(thin):
        subprocess.run(['lipo', exe, '-thin', 'arm64', '-output', thin], check=True)
    if not os.path.exists(rawfile):
        with open(rawfile, 'w') as f:
            subprocess.run(['nm', thin], stdout=f, check=True)
    if not os.path.exists(nmfile) or os.path.getmtime(nmfile) < os.path.getmtime(rawfile):
        with open(rawfile) as src, open(nmfile, 'w') as f:  # line for line, so both files stay aligned
            subprocess.run(['c++filt'], stdin=src, stdout=f, check=True)
    syms = []
    for raw, dem in zip(open(rawfile, errors='replace'), open(nmfile, errors='replace')):
        r, d = raw.rstrip('\n').split(' ', 2), dem.rstrip('\n').split(' ', 2)
        if len(r) == 3 and len(d) == 3 and r[0] and r[1] in 'tT':
            syms.append((int(r[0], 16), d[2], r[2]))
    syms.sort()
    import lief
    text = lief.parse(thin).get_section('__text')
    return syms, bytes(text.content), text.virtual_address, ver


def _load():
    syms, code, base, _ = load()
    return [(a, d) for a, d, _m in syms], code, base


def main():
    if len(sys.argv) < 3 or sys.argv[1] not in ('dis', 'callers', 'sym'):
        sys.exit(__doc__ or 'usage: rbmac.py dis|callers|sym <arg>')
    syms, code, base = _load()
    addrs = [a for a, _ in syms]

    def name_of(a):
        i = bisect.bisect_right(addrs, a) - 1
        if i < 0:
            return '?'
        return syms[i][1] + ('+0x%x' % (a - syms[i][0]) if a != syms[i][0] else '')

    cmd, q = sys.argv[1], sys.argv[2]
    if cmd == 'sym':
        for a, n in syms:
            if q in n:
                print('%#x %s' % (a, n))
        return
    if cmd == 'callers':
        import numpy as np
        w = np.frombuffer(code, dtype='<u4')
        addr = base + 4 * np.arange(len(w), dtype=np.int64)
        imm = (w & 0x03ffffff).astype(np.int64)
        imm = np.where(imm & 0x02000000, imm - 0x04000000, imm)
        tgt = int(q, 16)
        for op, mn in ((0x94000000, 'bl'), (0x14000000, 'b')):
            for h in addr[((w & 0xfc000000) == op) & (addr + imm * 4 == tgt)]:
                print('%#x: %s %#x  ; in %s' % (h, mn, tgt, name_of(int(h))))
        return
    import capstone
    md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)
    n = int(sys.argv[3]) if len(sys.argv) > 3 else 200
    starts = [int(q, 16)] if q.startswith('0x') else [a for a, nm in syms if q in nm][:4]
    for s in starts:
        i = bisect.bisect_right(addrs, s)
        end = addrs[i] if i < len(addrs) else s + 4 * n
        print('== %s @ %#x' % (name_of(s), s))
        off = s - base
        for ins in md.disasm(code[off:off + min(end - s, 4 * n)], s):
            extra = ''
            if ins.mnemonic in ('bl', 'b') and ins.op_str.startswith('#0x'):
                extra = '  ; ' + name_of(int(ins.op_str[1:], 16))[:100]
            print('%#x: %s %s%s' % (ins.address, ins.mnemonic, ins.op_str, extra))


if __name__ == '__main__':
    main()
