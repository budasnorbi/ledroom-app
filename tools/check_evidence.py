# Checks that the evidence quoted in commit messages is real: every
# "<address>: <instruction>", "<instruction> at <address>" and
# "<address>: <hex bytes>" claim is compared with the exe (AGENTS.md evidence
# rule 1). Catches made-up disassembly, which a passing check_offsets.py does not.
#
#   py tools/check_evidence.py                  # commits main..HEAD
#   py tools/check_evidence.py <rev-range>      # e.g. abc123..HEAD
#
# Addresses may be RVAs (0x2da4840) or VAs (0x142da4840 / 142da4840).
# A claim that does not match the current exe but sits next to a mention of the
# old version ("old exe", "previous version") is also tried against OLD_RB_EXE,
# and one next to a table version ("7.2.19") against that table's exe
# (RB_EXE_<version>, tools/offtables.py).
# A claim matches when the mnemonic is the same (je/jz-style aliases allowed)
# and every operand token of the real instruction appears, in order, at the
# start of the claimed operands (size words like "qword ptr" are ignored;
# numbers compare by value, VA == RVA + image base; "30h" == 0x30).
# "... -> 0xT" after a RIP-relative or branch instruction also checks its target.
#
# macOS claims (arm64 addresses 0x100000000.., "<symbol>+0x<off>: <insn>",
# "+0x<off>: <insn>" after a named function) are checked against the macOS
# binary by tools/evidence_mac.py (see there); without it they are skipped,
# and on macOS without the Windows exe the Windows claims are skipped.
#
# Exit 1 if any claim is wrong, or a commit that changes src/offsets.h has no
# checkable claim at all; else 0. A missing-evidence commit is repaired by a
# later commit titled "evidence: <sha>" whose message quotes checkable claims
# (history is never rewritten). A wrong value is repaired by a new commit that
# fixes it; the wrong claim itself stays FAIL in the history.
import re, subprocess, sys
sys.path.insert(0, 'tools')
import capstone
from dotenv_lite import env
from exeimg import Img
import offtables
import evidence_mac

HEX = r'(?:0x[0-9a-fA-F]+|[0-9a-fA-F]*\d[0-9a-fA-F]*h\b|\d+)'
ADDR = r'(?<![\w.+\[])(0x[0-9a-fA-F]{5,9}|14[0-9a-fA-F]{7})(?![\w\]])'
SIZEWORDS = {'byte', 'word', 'dword', 'qword', 'xmmword', 'ymmword', 'tbyte', 'ptr', 'short', 'near', 'far'}
ALIASES = [{'je', 'jz'}, {'jne', 'jnz'}, {'jb', 'jc', 'jnae'}, {'jae', 'jnb', 'jnc'}, {'jbe', 'jna'},
           {'ja', 'jnbe'}, {'jl', 'jnge'}, {'jge', 'jnl'}, {'jle', 'jng'}, {'jg', 'jnle'},
           {'sete', 'setz'}, {'setne', 'setnz'}, {'cmove', 'cmovz'}, {'cmovne', 'cmovnz'}]
OLD_HINT = re.compile(r'7\.2\.19|old exe|previous version', re.I)

_md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
MNEMONICS = {_md.insn_name(i) for i in range(1, 2000) if _md.insn_name(i)}
REGISTERS = {_md.reg_name(i) for i in range(1, 300) if _md.reg_name(i)}


def same_mnemonic(a, b):
    return a == b or any(a in s and b in s for s in ALIASES)


def num(tok):
    t = tok.lower()
    if t.startswith('0x'): return int(t, 16)
    if t.endswith('h'): return int(t[:-1], 16)
    return int(t)


def tokens(s):
    """Operand tokens: registers/words, numbers (as int), punctuation [ ] + - * ,"""
    out = []
    for m in re.finditer(HEX + r'|[A-Za-z_][\w]*|[\[\]+\-*,:]', s):
        t = m.group(0)
        if re.fullmatch(HEX, t): out.append(num(t))
        elif t.lower() in SIZEWORDS: continue
        else: out.append(t.lower())
    return out


def eq(a, b, base):
    if isinstance(a, int) and isinstance(b, int):
        return a == b or abs(a - b) == base or (a & 0xffffffffffffffff) == (b & 0xffffffffffffffff)
    return a == b


def match_ops(real, claim, base):
    """Real operand tokens must be a prefix of the claim tokens; returns (ok, claim tokens used)."""
    # capstone writes "rip + 0x10" and "rcx - 8"; accept "[rcx-8]" vs "[rcx + -8]" by normalising minus
    if len(claim) < len(real): return False
    return all(eq(r, c, base) for r, c in zip(real, claim))


def check_claim(im, addr, mnem, ops_text, arrow):
    rva = addr - im.base if addr >= im.base else addr
    if not im.in_text(rva): return 'BAD', 'not in .text'
    ins = im.insn_at(rva)
    if ins is None: return 'BAD', 'no instruction decodes there'
    real = '%s %s' % (ins.mnemonic, ins.op_str)
    if not same_mnemonic(mnem, ins.mnemonic):
        return 'BAD', 'exe has: %s' % real
    if not match_ops(tokens(ins.op_str), tokens(ops_text), im.base):
        return 'BAD', 'exe has: %s' % real
    if arrow is not None:
        t = Img.rip_target(ins)
        if t is None or not eq(t, arrow, im.base):
            return 'BAD', 'target is %s, not %#x' % (t and hex(t), arrow)
    return 'OK', real


def check_bytes(im, addr, hexbytes):
    rva = addr - im.base if addr >= im.base else addr
    want = bytes(int(x, 16) for x in hexbytes.split())
    got = im.img[rva:rva + len(want)]
    return ('OK', got.hex(' ')) if got == want else ('BAD', 'exe has: %s' % got.hex(' '))


# a claim also ends where the next "<addr>:" claim or a capitalised prose word
# starts (messages are whitespace-collapsed, so one claim per line runs together;
# mnemonics and registers are lower case)
CLAUSE_END = re.compile(r'[;()]|\s->|\s/\s|\.\s|\s(?=(?:0x[0-9a-fA-F]{5,9}|14[0-9a-fA-F]{7}):)|\s(?=[A-Z][a-z])')


def looks_like_operands(ops):
    """Only registers, numbers, size words and [ ] + - * , - no prose."""
    t = tokens(ops)
    words = [x for x in t if isinstance(x, str) and x[0].isalpha()]
    return bool(t) and all(w in REGISTERS for w in words) and bool(words or '[' in t)


def claims(msg):
    """Yield (pos, addr, kind, payload) from a commit message."""
    for m in re.finditer(ADDR + r':?\s*((?:[0-9A-Fa-f]{2}\s){2,}[0-9A-Fa-f]{2})(?![\w])', msg):
        yield m.start(), int(m.group(1), 16), 'bytes', m.group(2)
    # "<addr>: mnemonic operands" (capstone spells prefixed instructions
    # "lock cmpxchg" / "rep movsb", but insn_name knows only the verb)
    for m in re.finditer(ADDR + r':\s*(lock\s+|rep\s+)?([a-z][a-z0-9]{1,11})\b', msg):
        if m.group(3) not in MNEMONICS: continue
        rest = msg[m.end():]
        e = CLAUSE_END.search(rest)
        mnem = (('lock ' if m.group(2).startswith('lock') else 'rep ') + m.group(3)) if m.group(2) else m.group(3)
        yield m.start(), int(m.group(1), 16), 'insn', (mnem, rest[:e.start() if e else len(rest)], rest)
    # "mnemonic operands at <addr>"
    for m in re.finditer(r'\bat\s+' + ADDR, msg):
        head = msg[:m.start()]
        cut = max(head.rfind(c) for c in ';(:')
        clause = head[cut + 1:]
        w = [x for x in re.finditer(r'(?<![\w.])([a-z][a-z0-9]{1,11})\b', clause) if x.group(1) in MNEMONICS]
        # the first mnemonic word followed by nothing but operands ("and", "in" are mnemonics too)
        for x in w:
            ops = clause[x.end():]
            if looks_like_operands(ops):
                yield m.start(), int(m.group(1), 16), 'insn', (x.group(1), ops, '')
                break


def main():
    rng = sys.argv[1] if len(sys.argv) > 1 else 'main..HEAD'
    import os
    exe = env('RB_EXE') or (env('REKORDBOX_DIR', '.') + '\\rekordbox.exe')
    # macOS (no Windows exe): Windows claims are skipped; on Windows a missing exe stays an error
    new = Img(exe) if os.path.exists(exe) or sys.platform != 'darwin' else None
    old = Img(env('OLD_RB_EXE')) if env('OLD_RB_EXE') and new else None
    import rbmac
    mac = evidence_mac.MacImg() if rbmac.available() else None
    tables = {v: Img(offtables.exe(v)) for v in offtables.versions()
              if offtables.exe(v) and os.path.exists(offtables.exe(v))}
    # '-- .' and --relative: run from this project's root, which may be a
    # subfolder of a bigger repo (ledroom-app/rekordbox); other commits are skipped
    log = subprocess.run(['git', 'log', '--reverse', '--format=%H%x00%B%x01', rng, '--', '.'], capture_output=True,
                         text=True, encoding='utf-8', check=True).stdout
    results = []  # [sha, title, touches offsets.h, ok, wrong, lines]
    for entry in filter(str.strip, log.split('\x01')):
        sha, msg = entry.strip().split('\x00', 1)
        files = subprocess.run(['git', 'diff-tree', '--no-commit-id', '--name-only', '--relative', '-r', sha],
                               capture_output=True, text=True, check=True).stdout.split()
        title = msg.strip().splitlines()[0] if msg.strip() else ''
        msg = re.sub(r'\s+', ' ', msg)  # instructions are often wrapped across lines
        ok = wrong = 0
        skip_win = skip_mac = 0  # claims for a binary not on this machine
        lines = []
        seen = set()
        for pos, label, addr, mnem, rest, why in evidence_mac.claims(msg, mac, evidence_mac.mnemonic_ok):
            e = CLAUSE_END.search(rest)
            ops = rest[:e.start() if e else len(rest)]
            if not label.startswith('0x') and evidence_mac.is_x86_quote(ops):
                continue  # a Windows quote shaped like "Foo+0x12: mov eax, ..."
            if why:
                lines.append('  ? %s: %s %s' % (label, mnem, why))
                continue
            if not mac:
                skip_mac += 1
                continue
            if (addr, 'mac') in seen: continue
            seen.add((addr, 'mac'))
            st, info = evidence_mac.check(mac, addr, mnem, ops, tokens, match_ops)
            if st == 'OK': ok += 1
            else:
                wrong += 1
                lines.append('  WRONG %s (%#x): %s %s [mac %s] -> %s' % (label, addr, mnem, ops.strip()[:50], mac.version, info))
        for pos, addr, kind, payload in sorted(claims(msg), key=lambda c: c[0]):
            if evidence_mac.is_mac_addr(addr): continue  # the Mac binary's addresses: checked above
            if new is None:
                skip_win += 1
                continue
            if (addr, kind) in seen: continue
            seen.add((addr, kind))
            near = msg[max(0, pos - 100):pos + 100]
            ims = [new] + [tables[v] for v in tables if v in near] + ([old] if old and OLD_HINT.search(near) else [])
            for im in ims:
                if kind == 'bytes':
                    st, info = check_bytes(im, addr, payload)
                    what = payload
                else:
                    mnem, ops, rest = payload
                    am = re.match(r'\s*' + re.escape(ops) + r'\s*->\s*(' + HEX + ')', rest) if rest else None
                    st, info = check_claim(im, addr, mnem, ops, num(am.group(1)) if am else None)
                    what = (mnem + ' ' + ops.strip())[:60]
                if st == 'OK': break  # current exe first; the old one only next to a mention of it
            tag = ' [old exe]' if im is not new and st == 'OK' else ''
            if st == 'OK': ok += 1
            else:
                wrong += 1
                lines.append('  WRONG %#x: %s%s -> %s' % (addr, what, tag, info))
        if skip_win:
            lines.append('  (%d claim(s) skipped: Windows exe not here)' % skip_win)
        if skip_mac:
            lines.append('  (%d claim(s) skipped: macOS binary not here)' % skip_mac)
        results.append([sha, title, offtables.touches_tables(files), ok, wrong, lines, skip_win, skip_mac])
    # a later commit titled "evidence: <sha>" supplies the checkable evidence an earlier one lacked
    for r in results:
        m = re.match(r'evidence:\s*([0-9a-f]{7,40})', r[1])
        if m and (r[3] or r[6]) and not r[4]:  # r[6]: its Windows claims were skipped (no exe on this machine)
            for t in results:
                if t[0].startswith(m.group(1)): t[3] += r[3]; t[6] += r[6]; t[1] += '  (+evidence %s)' % r[0][:7]
    bad = 0
    for sha, title, touches, ok, wrong, lines, skip_win, skip_mac in results:
        # Windows claims skipped because the exe is not on this machine (macOS) are
        # unchecked here, not missing. Skipped Mac-shaped claims never excuse an
        # offset-table commit: on Windows, text like "Foo+0x12: mov ..." must not
        # stand in for checkable PE evidence.
        no_ev = touches and ok == 0 and not skip_win
        status = 'FAIL' if wrong or no_ev else 'SKIP' if (skip_win or skip_mac) and not ok else 'PASS'
        print('%s %s  %s  (%d ok, %d wrong%s)' % (status, sha[:7], title[:80],
                                               ok, wrong, ', changes offsets.h without checkable evidence' if no_ev else ''))
        for l in lines: print(l)
        bad += bool(wrong or no_ev)
    print('evidence: %d commit(s) failed' % bad)
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
