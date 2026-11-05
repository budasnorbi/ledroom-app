# Read memory of the running rekordbox process (for debugging the hook state).
import ctypes, ctypes.wintypes as w, struct, subprocess
k = ctypes.windll.kernel32
def pid():
    out = subprocess.check_output(['powershell','-NoProfile','-Command','(Get-Process rekordbox).Id']).decode().strip()
    return int(out.splitlines()[0])
h = k.OpenProcess(0x10 | 0x400, False, pid())
def read(addr, n):
    buf = ctypes.create_string_buffer(n); got = ctypes.c_size_t()
    ok = k.ReadProcessMemory(h, ctypes.c_void_p(addr), buf, n, ctypes.byref(got))
    return buf.raw[:got.value] if ok else None
def q(a): b = read(a, 8); return struct.unpack('<Q', b)[0] if b else None
def d(a): b = read(a, 4); return struct.unpack('<i', b)[0] if b else None

def cstr(a, n=64):
    b = read(a, n) or b''
    return b.split(b'\0')[0].decode('latin1')

def settings(base):
    """juce::PropertySet behind rekordbox3.settings: StringPairArray at +8 (keys +8, values +0x18)."""
    ps = q(q(base + 0x5d6fd88) + 8)
    kd, kn, vd = q(ps + 8), d(ps + 0x14), q(ps + 0x18)
    return {cstr(q(kd + 8*i)): cstr(q(vd + 8*i)) for i in range(kn)}

def write_code(addr, data):
    """Patch bytes in the live process (code pages)."""
    hp = k.OpenProcess(0x8 | 0x20 | 0x10 | 0x400, False, pid())
    old = ctypes.c_ulong()
    k.VirtualProtectEx(hp, ctypes.c_void_p(addr), len(data), 0x40, ctypes.byref(old))
    n = ctypes.c_size_t()
    ok = k.WriteProcessMemory(hp, ctypes.c_void_p(addr), data, len(data), ctypes.byref(n))
    k.VirtualProtectEx(hp, ctypes.c_void_p(addr), len(data), old.value, ctypes.byref(old))
    k.FlushInstructionCache(hp, ctypes.c_void_p(addr), len(data))
    return ok
