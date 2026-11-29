# Tiny mouse/keyboard/screen helper for driving rekordbox during tests (physical pixels).
#   py tools/ui.py click X Y | rclick X Y | dblclick X Y | drag X1 Y1 X2 Y2
#   py tools/ui.py wheel X Y N          (N notches, + = up)
#   py tools/ui.py key NAME [NAME ...]  (pressed together, e.g. "key shift left", "key space")
#   py tools/ui.py focus                (bring the rekordbox main window to the front)
#   py tools/ui.py shot PATH
import ctypes, sys, time
u = ctypes.windll.user32
u.SetProcessDPIAware()
def move(x, y): u.SetCursorPos(int(x), int(y))
def down(): u.mouse_event(2, 0, 0, 0, 0)
def up(): u.mouse_event(4, 0, 0, 0, 0)
def click(x, y): move(x, y); time.sleep(0.15); down(); time.sleep(0.05); up(); time.sleep(0.3)
def rclick(x, y):
    move(x, y); time.sleep(0.15); u.mouse_event(8, 0, 0, 0, 0); time.sleep(0.05); u.mouse_event(16, 0, 0, 0, 0); time.sleep(0.3)
def dblclick(x, y):
    move(x, y); time.sleep(0.15)
    for _ in range(2): down(); time.sleep(0.04); up(); time.sleep(0.06)
    time.sleep(0.3)
def wheel(x, y, n):
    move(x, y); time.sleep(0.15)
    for _ in range(abs(int(n))): u.mouse_event(0x800, 0, 0, 120 if n > 0 else -120, 0); time.sleep(0.08)
    time.sleep(0.3)
def drag(x1, y1, x2, y2):
    move(x1, y1); time.sleep(0.2); down(); time.sleep(0.2)
    for i in range(1, 21):
        move(x1 + (x2-x1)*i/20, y1 + (y2-y1)*i/20); time.sleep(0.03)
    time.sleep(0.3); up(); time.sleep(0.5)
VK = {'shift': 0x10, 'ctrl': 0x11, 'alt': 0x12, 'space': 0x20, 'enter': 0x0D, 'esc': 0x1B, 'tab': 0x09,
      'left': 0x25, 'up': 0x26, 'right': 0x27, 'down': 0x28, 'home': 0x24, 'end': 0x23,
      'pageup': 0x21, 'pagedown': 0x22, 'delete': 0x2E}
def key(*names):
    codes = [VK[n.lower()] if n.lower() in VK else ord(n.upper()) if len(n) == 1 else int(n, 0) for n in names]
    for c in codes: u.keybd_event(c, 0, 0, 0); time.sleep(0.03)
    for c in reversed(codes): u.keybd_event(c, 0, 2, 0); time.sleep(0.03)
    time.sleep(0.3)
def focus():
    sys.path.insert(0, 'tools'); import rbwin
    h = rbwin.main_hwnd()
    if not h: sys.exit('no rekordbox main window')
    u.ShowWindow(ctypes.c_void_p(h), 9); u.SetForegroundWindow(ctypes.c_void_p(h)); time.sleep(0.3)
def shot(path, scale=1600):
    from PIL import ImageGrab
    im = ImageGrab.grab(); im = im.resize((scale, scale*im.height//im.width)); im.save(path)
if __name__ == '__main__':
    cmd, a = sys.argv[1], sys.argv[2:]
    if cmd == 'click': click(*map(float, a[:2]))
    elif cmd == 'rclick': rclick(*map(float, a[:2]))
    elif cmd == 'dblclick': dblclick(*map(float, a[:2]))
    elif cmd == 'wheel': wheel(float(a[0]), float(a[1]), int(a[2]))
    elif cmd == 'drag': drag(*map(float, a[:4]))
    elif cmd == 'key': key(*a)
    elif cmd == 'focus': focus()
    elif cmd == 'shot': shot(a[0])
    else: sys.exit('unknown command ' + cmd)
