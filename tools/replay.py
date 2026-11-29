# StemMixer's MIDI replay channel ([Midi] Replay=1) and the controller mapping,
# for the live test tools on Windows and macOS (no Windows-only imports here;
# tools/memrec.py re-exports these names).
#
# Transport: Windows \\.\pipe\StemMixerMidi, macOS the Unix socket
# ~/Library/Application Support/StemMixer/midi.sock. Same line protocol: hex
# bytes per line, "C " prefix = through StemMixer's controller path first.
import os, socket, sys, time

IS_MAC = sys.platform == 'darwin'
SUPPORT_DIR = os.path.expanduser('~/Library/Application Support/StemMixer')  # macOS
PIPE = r'\\.\pipe\StemMixerMidi'
SOCK = os.path.join(SUPPORT_DIR, 'midi.sock')


def _env(key, default=None):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from dotenv_lite import env
    return env(key, default)


class _SocketWriter:
    """write() sends at once (socket.makefile's buffering=1 does not line-buffer on
    every Python: 3.15 held all lines until close)."""
    def __init__(self, sock):
        self.sock = sock

    def write(self, text):
        self.sock.sendall(text.encode('ascii'))
        return len(text)

    def flush(self):
        pass

    def close(self):
        self.sock.close()


def open_replay():
    """Text writer into the replay channel, each line delivered at once; OSError if StemMixer is not listening."""
    if not IS_MAC:
        return open(PIPE, 'w', buffering=1)
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect(SOCK)
    return _SocketWriter(s)


def replay_name():
    return SOCK if IS_MAC else PIPE


def stemmixer_ini(rbdir=None):
    """The installed StemMixer.ini: next to rekordbox.exe on Windows, the support folder on macOS."""
    if IS_MAC:
        return os.path.join(SUPPORT_DIR, 'StemMixer.ini')
    return os.path.join(rbdir or _env('REKORDBOX_DIR', ''), 'StemMixer.ini')


def stemmixer_log():
    if IS_MAC:
        return os.environ.get('STEMMIXER_LOG') or os.path.expanduser('~/Library/Logs/StemMixer.log')
    return os.path.join(os.environ['LOCALAPPDATA'], 'StemMixer.log')


def flx4_csv():
    if IS_MAC:
        app = _env('REKORDBOX_APP', '/Applications/rekordbox 7/rekordbox.app')
        p = os.path.join(app, 'Contents', 'Resources', 'MidiMappings', 'DDJ-FLX4.midi.csv')
        hint = 'REKORDBOX_APP in .env'
    else:
        p = os.path.join(_env('REKORDBOX_DIR', ''), 'MidiMappings', 'DDJ-FLX4.midi.csv')
        hint = 'REKORDBOX_DIR in .env'
    if not os.path.exists(p):
        sys.exit('mapping not found: %s (%s)' % (p, hint))
    return p


def csv_inputs(path):
    """function -> list of (status, data1) per deck (index 0 = deck 1, or the global one)."""
    out = {}
    for line in open(path, encoding='utf-8', errors='replace'):
        f = line.rstrip('\n').split(',')
        if len(f) < 6 or f[0].startswith(('@', '#')) or not f[1] or len(f[3]) != 4:
            continue
        st, d1 = int(f[3][:2], 16), int(f[3][2:], 16)
        decks = [x for x in f[4:6] if x != '']
        out[f[1]] = [(st + int(x), d1) for x in decks] if decks else [(st, d1)]
    return out


def m(*b):
    return ' '.join('%02X' % x for x in b)


def hires_msgs(st, cc, v):
    v = max(0, min(0x3fff, int(round(v * 0x3fff)) if v != 0.5 else 0x2000))
    return [m(st, cc, v >> 7), m(st, cc + 0x20, v & 0x7f)]


def press(st, n):
    return [m(st, n, 0x7f), m(st, n, 0)]


class PipeMover:
    """Sends each hold's MIDI through StemMixer's replay channel ([Midi] Replay=1)."""
    def __init__(self):
        try:
            self.f = open_replay()
        except OSError as e:
            sys.exit('cannot open %s (%s): is [Midi] Replay=1 set in the installed StemMixer.ini and rekordbox '
                     'restarted?' % (replay_name(), e))

    def __call__(self, c, hi, h):
        for msg in h.get('midi', []):
            self.f.write(msg + '\n')
            time.sleep(0.03)  # a hand never sends faster; rekordbox handles each message
        print('   %s -> %s  %s' % (c['name'], h['label'], ' | '.join(h.get('midi', [])) or '(no MIDI)'), flush=True)
        return 'ok'

    def close(self):
        self.f.close()
