# Tiny mouse/screen helper for driving rekordbox during tests (physical pixels).
import ctypes, sys, time
u = ctypes.windll.user32
u.SetProcessDPIAware()
def move(x, y): u.SetCursorPos(int(x), int(y))
def down(): u.mouse_event(2, 0, 0, 0, 0)
def up(): u.mouse_event(4, 0, 0, 0, 0)
def click(x, y): move(x, y); time.sleep(0.15); down(); time.sleep(0.05); up(); time.sleep(0.3)
def drag(x1, y1, x2, y2):
    move(x1, y1); time.sleep(0.2); down(); time.sleep(0.2)
    for i in range(1, 21):
        move(x1 + (x2-x1)*i/20, y1 + (y2-y1)*i/20); time.sleep(0.03)
    time.sleep(0.3); up(); time.sleep(0.5)
def shot(path, scale=1600):
    from PIL import ImageGrab
    im = ImageGrab.grab(); im = im.resize((scale, scale*im.height//im.width)); im.save(path)
if __name__ == '__main__':
    cmd = sys.argv[1]; a = [float(x) for x in sys.argv[2:-1]] if cmd != 'shot' else []
    if cmd == 'click': click(*map(float, sys.argv[2:4]))
    elif cmd == 'drag': drag(*map(float, sys.argv[2:6]))
    elif cmd == 'shot': shot(sys.argv[2])
