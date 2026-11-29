# rekordbox process/window helper for unattended live tests.
#   py tools/rbwin.py status            -> "running pid=N hwnd=0x..." / "not running"; exit 0 if running
#   py tools/rbwin.py wait [secs]       -> wait for the visible main window (default 180 s); exit 1 on timeout
#   py tools/rbwin.py close [secs]      -> WM_CLOSE to the main window, wait for exit (default 90 s);
#                                          answers rekordbox's "Now playing / Quit rekordbox?" with Yes;
#                                          exit 1 if it is still running (never kills it)
#   py tools/rbwin.py rect              -> client rect of the main window in screen pixels "x y w h"
#   py tools/rbwin.py dialogs           -> rekordbox's Windows dialogs (#32770, e.g. "Unexpected application
#                                          error" at startup); exit 1 if there is one
#   py tools/rbwin.py dismiss           -> press OK (IDOK) on those dialogs without focusing anything
#   py tools/rbwin.py agents            -> rekordboxAgent processes; "orphaned" when no rekordbox.exe runs
import ctypes, subprocess, sys, time
u = ctypes.windll.user32
u.SetProcessDPIAware()
u.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
u.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
u.IsWindowVisible.argtypes = [ctypes.c_void_p]
u.PostMessageW.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p]
u.GetClassNameW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]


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
        if p.value in ps and buf.value == 'rekordbox' and u.IsWindowVisible(h) and cls(h) != '#32770': res.append(h)
        return True
    u.EnumWindows(cb, 0)
    return res[0] if res else None


def cls(h):
    b = ctypes.create_unicode_buffer(64); u.GetClassNameW(h, b, 64)
    return b.value


def dialogs():
    """Visible standard dialogs (#32770) of rekordbox: titles; a task dialog's text is not readable by message."""
    ps = set(pids())
    res = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def cb(h, _):
        p = ctypes.c_ulong(); u.GetWindowThreadProcessId(h, ctypes.byref(p))
        if p.value in ps and u.IsWindowVisible(h) and cls(h) == '#32770':
            t = ctypes.create_unicode_buffer(128); u.GetWindowTextW(h, t, 128)
            res.append((h, t.value))
        return True
    u.EnumWindows(cb, 0)
    return res


def agents():
    out = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq rekordboxAgent.exe', '/FO', 'CSV', '/NH'],
                         capture_output=True, text=True).stdout
    return [int(l.split('","')[1]) for l in out.splitlines() if l.startswith('"rekordboxAgent.exe"')]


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
    if cmd == 'dialogs':
        ds = dialogs()
        for h, t in ds:
            print('dialog %s %r' % (hex(h), t))
        if not ds: print('no dialog')
        sys.exit(1 if ds else 0)
    if cmd == 'dismiss':
        ds = dialogs()
        for h, t in ds:
            u.PostMessageW(ctypes.c_void_p(h), 0x0111, ctypes.c_void_p(1), None)  # WM_COMMAND IDOK, no focus change
            print('pressed OK on %s %r' % (hex(h), t))
        if not ds: print('no dialog')
        sys.exit(0)
    if cmd == 'agents':
        a, ps = agents(), pids()
        print('rekordboxAgent pids %s%s' % (a, ' (orphaned: no rekordbox.exe running)' if a and not ps else ''))
        sys.exit(1 if a and not ps else 0)
    sys.exit('usage: rbwin.py status|wait|close|rect|dialogs|dismiss|agents [secs]')


if __name__ == '__main__':
    main()
