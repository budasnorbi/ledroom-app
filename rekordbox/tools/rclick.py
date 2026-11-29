# Right-click at screen pixel (x, y) - toggles a stem kill on the StemMixer knobs.
import ctypes, sys, time
u = ctypes.windll.user32; u.SetProcessDPIAware()
u.SetCursorPos(int(sys.argv[1]), int(sys.argv[2])); time.sleep(0.2)
u.mouse_event(8, 0, 0, 0, 0); time.sleep(0.05); u.mouse_event(16, 0, 0, 0, 0); time.sleep(0.3)
