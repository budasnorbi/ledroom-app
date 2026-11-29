# One loaded exe as an object, so a script can hold two versions at once
# (rb.py is a module-level singleton bound to RB_EXE). Used by sigport.py and
# check_evidence.py. Same xref cache file format as rb.py (work/riprefs_<size>.pkl).
import os, pickle, struct
import numpy as np, pefile, capstone
from capstone import x86


class Img:
    def __init__(self, path):
        self.path = path
        self.pe = pefile.PE(path, fast_load=True)
        self.base = self.pe.OPTIONAL_HEADER.ImageBase
        self.img = self.pe.get_memory_mapped_image()
        self.arr = np.frombuffer(self.img, dtype=np.uint8)
        t = next(s for s in self.pe.sections if s.Name.startswith(b'.text'))
        self.ts, self.te = t.VirtualAddress, t.VirtualAddress + t.Misc_VirtualSize
        self.text = self.img[self.ts:self.te]
        self.md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
        self.md.detail = True
        self._pdata = None
        self._rip = None

    def in_text(self, rva): return self.ts <= rva < self.te
    def u32(self, r): return struct.unpack_from('<I', self.img, r)[0]
    def u64(self, r): return struct.unpack_from('<Q', self.img, r)[0]

    def func_of(self, rva):
        """(begin, end) of the .pdata function containing rva, or None."""
        if self._pdata is None:
            p = next(s for s in self.pe.sections if s.Name.startswith(b'.pdata'))
            raw = np.frombuffer(self.img[p.VirtualAddress:p.VirtualAddress + p.Misc_VirtualSize], dtype=np.uint32)
            raw = raw[:len(raw) // 3 * 3].reshape(-1, 3)
            self._pdata = raw[raw[:, 0] != 0]
        i = np.searchsorted(self._pdata[:, 0], rva, side='right') - 1
        if i < 0: return None
        b, e = int(self._pdata[i][0]), int(self._pdata[i][1])
        return (b, e) if b <= rva < e else None

    def rip_refs(self):
        """target_rva -> [rva of the modrm byte] for every RIP-relative disp32 in .text (heuristic scan)."""
        if self._rip is not None: return self._rip
        cache = 'work/riprefs_%x.pkl' % os.path.getsize(self.path)
        if os.path.exists(cache):
            with open(cache, 'rb') as f: self._rip = pickle.load(f)
            return self._rip
        t = self.arr[self.ts:self.te]
        idx = np.nonzero((t[1:-6] & 0xC7) == 0x05)[0] + 1
        d = (t[idx + 1].astype(np.int64) | (t[idx + 2].astype(np.int64) << 8)
             | (t[idx + 3].astype(np.int64) << 16) | (t[idx + 4].astype(np.int64) << 24))
        d = np.where(d >= 2**31, d - 2**32, d)
        tgt = self.ts + idx + 5 + d
        ok = (tgt > 0) & (tgt < len(self.img))
        res = {}
        for i, tg in zip(idx[ok], tgt[ok]):
            res.setdefault(int(tg), []).append(int(self.ts + i))
        os.makedirs('work', exist_ok=True)
        with open(cache, 'wb') as f: pickle.dump(res, f)
        self._rip = res
        return res

    def insns(self, start, end):
        """Linear disassembly of [start, end) (rva), capstone instructions with detail."""
        return list(self.md.disasm(self.img[start:end], self.base + start))

    def insn_at(self, rva):
        for i in self.md.disasm(self.img[rva:rva + 16], self.base + rva):
            return i
        return None

    @staticmethod
    def rip_target(ins):
        """Target VA of a RIP-relative memory operand or a relative branch/call, else None."""
        for op in ins.operands:
            if op.type == x86.X86_OP_MEM and op.mem.base == x86.X86_REG_RIP:
                return ins.address + ins.size + op.mem.disp
        if ins.group(capstone.CS_GRP_BRANCH_RELATIVE):
            for op in ins.operands:
                if op.type == x86.X86_OP_IMM:
                    return op.imm
        return None

    @staticmethod
    def reloc_mask(ins):
        """Per-byte mask of ins: True = keep, False = displacement that moves between builds."""
        m = [True] * ins.size
        for op in ins.operands:
            if op.type == x86.X86_OP_MEM and op.mem.base == x86.X86_REG_RIP and ins.disp_size:
                for k in range(ins.disp_offset, ins.disp_offset + ins.disp_size): m[k] = False
        if ins.group(capstone.CS_GRP_BRANCH_RELATIVE) and ins.imm_size:
            for k in range(ins.imm_offset, ins.imm_offset + ins.imm_size): m[k] = False
        return m
