# macOS (arm64) half of tools/check_evidence.py: checks the evidence quoted for
# mac/stemmixer.mm against the symbolized arm64 slice of REKORDBOX_APP
# (tools/rbmac.py). Claims it understands (commit messages are whitespace-collapsed):
#
#   0x102b98464: ldr s0, [x8, #0xe4]                  absolute VA (0x100000000..0x13fffffff)
#   __ZN6rbxfrm12DjPlayerUnitcvPNS_11ISyncMasterEEv+0x14: ldr x8, [x0, #0x2d8]
#   updatePlayHead+0x44: ldr s0, [x8, #0xe4]          demangled name or its unique tail
#   AudioPlayerState::isPlayingNormaly() const+0xc: ldrb w8, [x0, #8]
#   +0x48: str s0, [x19, #0x190]                      relative to the current function: the
#                                                     last symbol claim, or the function holding
#                                                     the last Mac address mentioned
#   0x10235c51c: bl launchUpmgr                       a branch may name its target symbol
#
# Operands match like on Windows (the real tokens are a prefix of the claim;
# numbers by value; '#' ignored). "name+0x..:" / "+0x..:" text with x86-only
# operands is a Windows quote and ignored here. A name that resolves to no or several symbols,
# or a bare offset with no function before it, is UNRESOLVED (reported, not
# wrong). Without the Mac binary (e.g. on Windows) Mac claims are SKIPPED.
import bisect, re

MAC_LO, MAC_HI = 0x100000000, 0x140000000
MACADDR = r'(?<![\w.+\[#])(0x1[0-3][0-9a-fA-F]{7})(?![\w\]])'
MNEM = r'([a-z][a-z0-9]*(?:\.[a-z]{2})?)\b'
NAME = r'(__Z[\w$.]+|[A-Za-z_~][\w~$]*(?:::[\w~$]+)*(?:\([^()]*\))?(?: const)?)'


def _arm64_mnemonics():
    import capstone
    md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)
    return {md.insn_name(i) for i in range(1, 2000) if md.insn_name(i)}


ARM64_MNEMONICS = _arm64_mnemonics()


def _x86_registers():
    import capstone
    md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
    return {md.reg_name(i) for i in range(1, 300) if md.reg_name(i)}


X86_REGISTERS = _x86_registers()
ARM64_REG = re.compile(r'^(?:[xwbhsdqv](?:[0-9]|[12][0-9]|3[01])|sp|wsp|xzr|wzr|lr|fp)$')


def is_x86_quote(ops):
    """Operands of a Windows quote: an x86 register and no arm64 register ("mov eax,
    [rcx+0x10]"). Such text in a "name+0x..:" / "+0x..:" claim is not Mac evidence."""
    words = {w.lower() for w in re.findall(r'(?<![\w])[A-Za-z_]\w*', ops)}  # not the x10 in 0x10
    return any(w in X86_REGISTERS for w in words) and not any(ARM64_REG.match(w) for w in words)


def mnemonic_ok(m):
    return m.split('.')[0] in ARM64_MNEMONICS


def is_mac_addr(a):
    return MAC_LO <= a < MAC_HI


class MacImg:
    def __init__(self):
        import capstone, rbmac
        syms, self.code, self.base, self.version = rbmac.load()
        self.syms = syms
        self.addrs = [a for a, _d, _m in syms]
        self.by_mangled = {}
        for a, _d, m in syms:
            self.by_mangled.setdefault(m, a)
        self.md = capstone.Cs(capstone.CS_ARCH_ARM64, capstone.CS_MODE_ARM)
        self.mnemonics = {self.md.insn_name(i) for i in range(1, 2000) if self.md.insn_name(i)}

    def in_text(self, a):
        return self.base <= a < self.base + len(self.code) and a % 4 == 0

    def insn_at(self, a):
        if not self.in_text(a):
            return None
        off = a - self.base
        return next(self.md.disasm(self.code[off:off + 4], a), None)

    def func_of(self, a):
        i = bisect.bisect_right(self.addrs, a) - 1
        return (self.syms[i][0], self.syms[i][1]) if i >= 0 else (None, None)

    def name_of(self, a):
        start, name = self.func_of(a)
        return name if start == a else name and '%s+0x%x' % (name, a - start)

    def resolve(self, name, ctx=None):
        """Start of the one function `name` denotes, or (None, why). Several
        matches resolve to `ctx` when it is one of them (the function the message
        is talking about)."""
        if name.startswith('__Z'):
            a = self.by_mangled.get(name)
            return (a, None) if a else (None, 'no symbol %s' % name)
        want = name.replace(' ', '')
        hits = set()
        for a, d, _m in self.syms:
            if 'thunk' in d and 'thunk' not in name:
                continue
            full = d.replace(' ', '')
            if '(' in want:
                ok = full == want or full.endswith('::' + want)
            else:
                stem = full.split('(')[0]
                ok = stem == want or stem.endswith('::' + want)
            if ok:
                hits.add(a)
        if len(hits) == 1:
            return hits.pop(), None
        if ctx in hits:
            return ctx, None
        return None, '%s: %s' % (name, 'no symbol' if not hits else '%d symbols' % len(hits))


def claims(msg, img, mnemonic_ok):
    """Yield (pos, label, addr or None, mnem, rest, why) in message order."""
    events = []
    for m in re.finditer(MACADDR + r'(:\s*' + MNEM + r')?', msg):
        a = int(m.group(1), 16)
        events.append((m.start(), 'abs' if m.group(2) else 'mention', a, m.group(3), msg[m.end():]))
    for m in re.finditer(r'(?<![\w:~$.])' + NAME + r'\+(0x[0-9a-fA-F]+):\s*' + MNEM, msg):
        events.append((m.start(), 'sym', (m.group(1), int(m.group(2), 16)), m.group(3), msg[m.end():]))
    for m in re.finditer(r'(?:^|(?<=[\s/.]))\+(0x[0-9a-fA-F]+):\s*' + MNEM, msg):
        events.append((m.start(), 'rel', int(m.group(1), 16), m.group(2), msg[m.end():]))
    ctx = None  # start of the current function
    for pos, kind, val, mnem, rest in sorted(events, key=lambda e: e[0]):
        if kind == 'mention':
            if img and img.in_text(val):
                ctx = img.func_of(val)[0]
            continue
        if not mnemonic_ok(mnem):
            continue
        if kind == 'abs':
            if img:
                ctx = img.func_of(val)[0]
            yield pos, '%#x' % val, val, mnem, rest, None
        elif kind == 'sym':
            name, off = val
            label = '%s+%#x' % (name, off)
            if not img:
                yield pos, label, None, mnem, rest, None
                continue
            start, why = img.resolve(name, ctx)
            if start is None:
                yield pos, label, None, mnem, rest, why
                continue
            ctx = start
            yield pos, label, start + off, mnem, rest, None
        else:
            label = '+%#x' % val
            if img and ctx is None:
                yield pos, label, None, mnem, rest, 'no function named before it'
            else:
                yield pos, label, (ctx + val) if img else None, mnem, rest, None


BRANCHES = {'b', 'bl'}


def check(img, addr, mnem, ops_text, tokens, match_ops):
    ins = img.insn_at(addr)
    if ins is None:
        return 'BAD', 'not an instruction in __text'
    real = '%s %s' % (ins.mnemonic, ins.op_str)
    if mnem != ins.mnemonic:
        return 'BAD', 'binary has: %s' % real
    claim = ops_text.strip()
    # "bl launchUpmgr": a branch named by its target symbol
    if ins.mnemonic.split('.')[0] in BRANCHES and claim and not claim.startswith(('#', '0x')) and \
            ins.op_str.startswith('#0x'):
        tgt = img.name_of(int(ins.op_str[1:], 16)) or '?'
        want = claim.split()[0].replace(' ', '')
        full = tgt.replace(' ', '')
        ok = full.startswith(want) or ('::' + want) in full
        return ('OK', '%s -> %s' % (real, tgt)) if ok else ('BAD', 'branches to %s' % tgt)
    if not match_ops(tokens(ins.op_str), tokens(claim), 0):
        return 'BAD', 'binary has: %s' % real
    return 'OK', real
