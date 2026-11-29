# Shared helpers for static analysis of rekordbox.exe
import pefile, numpy as np, capstone, re, os, pickle
from dotenv_lite import env
EXE = env("RB_EXE") or os.path.join(env("REKORDBOX_DIR") or ".", "rekordbox.exe")
pe = pefile.PE(EXE, fast_load=True)
BASE = pe.OPTIONAL_HEADER.ImageBase
img = pe.get_memory_mapped_image()
text = next(s for s in pe.sections if s.Name.startswith(b'.text'))
TS, TE = text.VirtualAddress, text.VirtualAddress + text.Misc_VirtualSize
arr = np.frombuffer(img, dtype=np.uint8)
md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64); md.detail = False

def rva_of_str(s, wide=False):
    b = s.encode('utf-16le') if wide else s.encode()
    out = []; i = img.find(b)
    while i != -1:
        out.append(i); i = img.find(b, i+1)
    return out

_rip = None
def rip_refs():
    """All RIP-relative disp32 references in .text: dict target_rva -> [instr_rva]."""
    global _rip
    if _rip is not None: return _rip
    cache = 'work/riprefs_%x.pkl' % os.path.getsize(EXE)
    if os.path.exists(cache):
        _rip = pickle.load(open(cache,'rb')); return _rip
    t = arr[TS:TE]
    modrm = t[1:-6]
    # candidate: modrm with mod=00 rm=101
    idx = np.nonzero((modrm & 0xC7) == 0x05)[0] + 1  # index of modrm byte
    d = t[idx+1].astype(np.int64) | (t[idx+2].astype(np.int64)<<8) | (t[idx+3].astype(np.int64)<<16) | (t[idx+4].astype(np.int64)<<24)
    d = np.where(d >= 2**31, d - 2**32, d)
    res = {}
    # instruction end is unknown (immediates); assume end = modrm+5 (no imm) -> covers lea/mov/call
    tgt = TS + idx + 5 + d
    ok = (tgt > 0) & (tgt < len(img))
    for i, tg in zip(idx[ok], tgt[ok]):
        res.setdefault(int(tg), []).append(int(TS + i))  # rva of modrm byte
    _rip = res
    os.makedirs(os.path.dirname(cache), exist_ok=True)
    pickle.dump(res, open(cache,'wb'))
    return res

def xrefs(rva):
    return rip_refs().get(rva, [])

_pdata = None
def func_of(rva):
    """Find function start containing rva via .pdata."""
    global _pdata
    if _pdata is None:
        p = next(s for s in pe.sections if s.Name.startswith(b'.pdata'))
        raw = np.frombuffer(img[p.VirtualAddress:p.VirtualAddress+p.Misc_VirtualSize], dtype=np.uint32)
        raw = raw[:len(raw)//3*3].reshape(-1,3)
        _pdata = raw[raw[:,0]!=0]
    i = np.searchsorted(_pdata[:,0], rva, side='right') - 1
    if i < 0: return None
    b, e, u = map(int, _pdata[i])
    if b <= rva < e: return (b, e)
    return None

def dis(start, end, maxn=10000):
    out=[]
    for ins in md.disasm(img[start:end], BASE+start):
        out.append(f"{ins.address:x}: {ins.mnemonic} {ins.op_str}")
        if len(out)>=maxn: break
    return "\n".join(out)

def cstr(rva, n=200):
    e = img.find(b'\0', rva, rva+n); return img[rva:e].decode('latin1')

import struct
def u32(r): return struct.unpack_from('<I', img, r)[0]
def u64(r): return struct.unpack_from('<Q', img, r)[0]

def find_u32(val, align=4):
    v = np.frombuffer(img[:len(img)//4*4], dtype=np.uint32)
    return [int(i)*4 for i in np.nonzero(v == val)[0]]

def find_u64(val):
    out=[]; b=struct.pack('<Q', val); i=img.find(b)
    while i!=-1: out.append(i); i=img.find(b,i+1)
    return out

def vtables_for(mangled):
    """mangled: '.?AVFoo@@' -> list of (vtable_rva, col_offset)"""
    res=[]
    for nr in rva_of_str(mangled+'\0'):
        td = nr - 0x10
        for c in find_u32(td):
            col = c - 12
            if u32(col) != 1: continue
            for p in find_u64(BASE+col):
                res.append((p+8, u32(col+4)))
    return res

def vt_funcs(vt, n=40):
    out=[]
    for i in range(n):
        q=u64(vt+8*i)
        if not (BASE+TS <= q < BASE+TE): break
        out.append(q-BASE)
    return out

_calls=None
def call_refs(target):
    """E8/E9 rel32 call/jmp sites to target rva."""
    t = arr[TS:TE].astype(np.int64)
    global _calls
    if _calls is None:
        idx = np.nonzero((arr[TS:TE-5]==0xE8)|(arr[TS:TE-5]==0xE9))[0]
        tt = arr[TS:TE]
        d = tt[idx+1].astype(np.int64)|(tt[idx+2].astype(np.int64)<<8)|(tt[idx+3].astype(np.int64)<<16)|(tt[idx+4].astype(np.int64)<<24)
        d = np.where(d>=2**31, d-2**32, d)
        _calls = (idx+TS, idx+TS+5+d)
    s, g = _calls
    return [int(x) for x in s[g==target]]

def vt_owner(slot):
    """Walk back from a vtable slot to its COL; return (vtable_rva, slot_index, class_name)."""
    r = slot
    for _ in range(2000):
        q = u64(r - 8)
        c = q - BASE
        if 0 < c < len(img)-24 and u32(c) == 1:
            td = u32(c+12)
            if 0 < td < len(img):
                name = cstr(td+0x10)
                if name.startswith('.?A'):
                    return r, (slot-r)//8, name
        r -= 8
    return None
