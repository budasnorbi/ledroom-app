# rekordbox process/window helper for unattended live tests.
#   py tools/rbwin.py status            -> "running pid=N hwnd=0x..." / "not running"; exit 0 if running
#   py tools/rbwin.py wait [secs]       -> wait for the visible main window (default 180 s); exit 1 on timeout
#   py tools/rbwin.py close [secs]      -> WM_CLOSE to the main window, wait for exit (default 90 s);
#                                          answers rekordbox's "Now playing / Quit rekordbox?" with Yes;
#                                          exit 1 if it is still running (never kills it)
#   py tools/rbwin.py rect              -> client rect of the main window in screen pixels "x y w h"
import ctypes, subprocess, sys, time
u = ctypes.windll.user32
u.SetProcessDPIAware()
u.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
u.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
u.IsWindowVisible.argtypes = [ctypes.c_void_p]
u.PostMessageW.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p]


def pids():
    out = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq rekordbox.exe', '/FO', 'CSV', '/NH'],
                         capture_output=True, text=True).stdout
    return [int(l.split('","')[1]) for l in out.splitlines() if l.startswith('"rekordbox.exe"')]


def main_hwnd():
    ps = set(pids())
    res = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def cb(h, _):
        p = ctypes.c_ulong(); u.GetWindowThreadProcessId(h, ctypes.byref(p))
        buf = ctypes.create_unicode_buffer(64); u.GetWindowTextW(h, buf, 64)
        if p.value in ps and buf.value == 'rekordbox' and u.IsWindowVisible(h): res.append(h)
        return True
    u.EnumWindows(cb, 0)
    return res[0] if res else None


def quit_dialog():
    """rekordbox's 'Now playing / Quit rekordbox?  [Yes] [No]' window, shown on close while a deck plays."""
    ps = set(pids())
    res = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def cb(h, _):
        p = ctypes.c_ulong(); u.GetWindowThreadProcessId(h, ctypes.byref(p))
        buf = ctypes.create_unicode_buffer(64); u.GetWindowTextW(h, buf, 64)
        if p.value in ps and buf.value == 'Now playing' and u.IsWindowVisible(h): res.append(h)
        return True
    u.EnumWindows(cb, 0)
    return res[0] if res else None


def confirm_quit(h):
    """Click Yes: the left of the two buttons, at 43 % / 81 % of the dialog (measured on 7.2.20, 400x194)."""
    r = (ctypes.c_long * 4)(); u.GetWindowRect(ctypes.c_void_p(h), r)
    x = r[0] + int((r[2] - r[0]) * 0.435); y = r[1] + int((r[3] - r[1]) * 0.81)
    u.SetForegroundWindow(ctypes.c_void_p(h)); time.sleep(0.3)
    u.SetCursorPos(x, y); time.sleep(0.15)
    u.mouse_event(2, 0, 0, 0, 0); time.sleep(0.05); u.mouse_event(4, 0, 0, 0, 0)
    print('confirmed the "Quit rekordbox?" dialog at', x, y)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'status'
    secs = float(sys.argv[2]) if len(sys.argv) > 2 else None
    if cmd == 'status':
        ps, h = pids(), main_hwnd()
        print('running pid=%s hwnd=%s' % (ps, h and hex(h)) if ps else 'not running')
        sys.exit(0 if ps else 1)
    if cmd == 'wait':
        end = time.time() + (secs or 180)
        while time.time() < end:
            h = main_hwnd()
            if h: print('main window', hex(h)); sys.exit(0)
            time.sleep(2)
        print('timeout: no visible rekordbox main window'); sys.exit(1)
    if cmd == 'close':
        if not pids(): print('not running'); sys.exit(0)
        h = main_hwnd()
        if h: u.PostMessageW(h, 0x0010, None, None)  # WM_CLOSE
        end = time.time() + (secs or 90)
        confirmed = False
        while time.time() < end and pids():
            time.sleep(2)
            d = None if confirmed else quit_dialog()
            if d: confirm_quit(d); confirmed = True
        if pids(): print('still running after WM_CLOSE (a dialog may be open); not killed'); sys.exit(1)
        print('closed'); sys.exit(0)
    if cmd == 'rect':
        h = main_hwnd()
        if not h: print('no main window'); sys.exit(1)
        r = (ctypes.c_long * 4)(); u.GetClientRect(ctypes.c_void_p(h), r)
        pt = (ctypes.c_long * 2)(0, 0); u.ClientToScreen(ctypes.c_void_p(h), pt)
        print(pt[0], pt[1], r[2], r[3]); sys.exit(0)
    sys.exit('usage: rbwin.py status|wait|close|rect [secs]')


if __name__ == '__main__':
    main()
