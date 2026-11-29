# Dump the JUCE component tree of rekordbox's main window (name, bounds, class).
import sys, ctypes, struct
sys.path.insert(0, 'tools')
from mem import *
import mem
u = ctypes.windll.user32
u.GetWindowLongPtrW.restype = ctypes.c_longlong
u.GetWindowLongPtrW.argtypes = [ctypes.c_void_p, ctypes.c_int]
u.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
u.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
u.IsWindowVisible.argtypes = [ctypes.c_void_p]
BASE = mem.image_base()  # live load address of rekordbox.exe
import rb  # static image for RTTI names
FLAGS = 0xe8  # juce_layout::kFlags (JUCE 8.0.8; 0xd8 in JUCE 7)

PID = pid()

def main_hwnd():
    res = []
    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def cb(h, _):
        p = ctypes.c_ulong(); u.GetWindowThreadProcessId(h, ctypes.byref(p))
        buf = ctypes.create_unicode_buffer(64); u.GetWindowTextW(h, buf, 64)
        if p.value == PID and buf.value == 'rekordbox' and u.IsWindowVisible(h): res.append(h)
        return True
    u.EnumWindows(cb, 0); return res[0]

def clsname(obj):
    vt = q(obj)
    if not vt: return '?'
    col = q(vt - 8)
    try:
        td = rb.u32(col - BASE + 12); return rb.cstr(td + 0x10)[4:-2]
    except Exception: return '?'

def walk(c, depth, ox, oy, out, maxd):
    name = cstr(q(c + 8) or 0, 80) if q(c+8) else ''
    x, y, w, h = struct.unpack('<4i', read(c + 0x38, 16))
    if not (d(c + FLAGS) or 0) & 2: return  # componentFlags.visibleFlag
    out.append((depth, clsname(c), name, ox + x, oy + y, w, h, c))
    if depth >= maxd: return
    data, n = q(c + 0x58), d(c + 0x64)
    for i in range(min(n or 0, 500)):
        walk(q(data + 8*i), depth + 1, ox + x, oy + y, out, maxd)

if __name__ == '__main__':
    h = main_hwnd(); peer = u.GetWindowLongPtrW(h, 8)
    top = q(peer + 8)
    out = []; walk(top, 0, 0, 0, out, int(sys.argv[1]) if len(sys.argv) > 1 else 30)
    for dpt, cls, name, x, y, w, hh, c in out:
        print(f"{'  '*dpt}{cls} '{name}' {x},{y} {w}x{hh} @{c:x}")
