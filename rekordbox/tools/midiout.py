# Send raw MIDI short messages to a controller (e.g. to probe pad LEDs).
#   py tools/midiout.py list
#   py tools/midiout.py send DEVICE "97 10 7F" ["97 11 40" ...] [--gap SECONDS]
# DEVICE is a substring of the output's name (e.g. DDJ-FLX4). winmm output ports are
# usually exclusive: while rekordbox holds the controller's output, opening it fails
# (MMSYSERR_ALLOCATED = 4); close rekordbox first.
import ctypes, sys, time
w = ctypes.windll.winmm


class Caps(ctypes.Structure):
    _fields_ = [('wMid', ctypes.c_ushort), ('wPid', ctypes.c_ushort), ('v', ctypes.c_uint),
                ('name', ctypes.c_wchar * 32), ('tech', ctypes.c_ushort), ('voices', ctypes.c_ushort),
                ('notes', ctypes.c_ushort), ('mask', ctypes.c_ushort), ('sup', ctypes.c_uint)]


def outputs():
    res = []
    for i in range(w.midiOutGetNumDevs()):
        c = Caps(); w.midiOutGetDevCapsW(i, ctypes.byref(c), ctypes.sizeof(c)); res.append((i, c.name))
    return res


def main():
    a = sys.argv[1:]
    if not a or a[0] == 'list':
        for i, n in outputs(): print('out', i, n)
        return
    if a[0] != 'send' or len(a) < 3: sys.exit(__doc__)
    gap = 1.0
    if '--gap' in a:
        k = a.index('--gap'); gap = float(a[k + 1]); del a[k:k + 2]
    dev = next((i for i, n in outputs() if a[1].lower() in n.lower()), None)
    if dev is None: sys.exit('no MIDI output matching %r' % a[1])
    h = ctypes.c_void_p()
    r = w.midiOutOpen(ctypes.byref(h), dev, None, None, 0)
    if r: sys.exit('midiOutOpen failed: %d%s' % (r, ' (port in use - close rekordbox)' if r == 4 else ''))
    try:
        for m in a[2:]:
            b = [int(x, 16) for x in m.split()]
            word = b[0] | (b[1] << 8) | ((b[2] if len(b) > 2 else 0) << 16)
            r = w.midiOutShortMsg(h, word)
            print('sent', m, '->', r)
            time.sleep(gap)
    finally:
        w.midiOutClose(h)


if __name__ == '__main__':
    main()
