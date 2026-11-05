# For each global: find "call X; mov [G], rax" writers, then name the class X returns (vtables/strings X and its callees use).
import sys, re
sys.path.insert(0, 'tools')
from rb import *

def rtti_of_vtable(v):
    try:
        col = u64(v - 8) - BASE
        if 0 < col < len(img) and u32(col) == 1:
            n = cstr(u32(col + 12) + 0x10)
            if n.startswith('.?A'): return n
    except Exception:
        pass
    return None

def refs_in(f, depth=0, seen=None):
    seen = seen if seen is not None else set()
    r = func_of(f)
    if not r or r[0] in seen: return set()
    seen.add(r[0])
    out = set()
    for i in md.disasm(img[r[0]:min(r[1], r[0] + 0x600)], BASE + r[0]):
        m = re.search(r'\[rip \+ (0x[0-9a-f]+)\]', i.op_str)
        if m and i.mnemonic == 'lea':
            t = i.address - BASE + i.size + int(m.group(1), 16)
            n = rtti_of_vtable(t)
            if n: out.add(n)
            else:
                s = cstr(t, 80) if 0 < t < len(img) else ''
                if len(s) > 5 and s.isprintable(): out.add('"' + s + '"')
        if depth < 2 and i.mnemonic == 'call' and i.op_str.startswith('0x'):
            out |= refs_in(int(i.op_str, 16) - BASE, depth + 1, seen)
    return out

if __name__ == "__main__":
 for g in [int(x, 16) for x in sys.argv[1:]]:
      print('=' * 10, hex(g))
      for x in xrefs(g):
          f = func_of(x)
          if not f: continue
          ins = list(md.disasm(img[f[0]:f[1]], BASE + f[0]))
          k = [n for n, i in enumerate(ins) if i.address - BASE <= x < i.address - BASE + i.size]
          if not k: continue
          k = k[0]
          i = ins[k]
          if i.mnemonic == 'mov' and i.op_str.startswith('qword ptr [rip') and k > 0 and ins[k - 1].mnemonic == 'call':
              callee = int(ins[k - 1].op_str, 16) - BASE if ins[k - 1].op_str.startswith('0x') else None
              print('  written from getter', hex(callee) if callee else ins[k - 1].op_str, 'in', hex(f[0]))
              if callee: print('    getter uses:', sorted(refs_in(callee))[:15])
