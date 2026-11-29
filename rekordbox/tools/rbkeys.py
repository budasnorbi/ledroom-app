# Drive rekordbox through its own keyboard shortcuts (official, version-independent),
# looked up by command id in the ACTIVE keyboard preset, so the keys follow the user's mapping.
#   py tools/rbkeys.py list                 -> named actions and their keys in the active preset
#   py tools/rbkeys.py do ACTION [ACTION..] -> focus the main window, press each action's keys
#   py tools/rbkeys.py do --here ACTION     -> press without refocusing (e.g. load1 after
#                                              selecting a row in the separate browser window)
# Active preset: <VALUE name="performaceKeyMapping"> in %APPDATA%\Pioneer\rekordbox6\rekordbox3.settings
# -> KeyMappings\rekordbox_<id>.mappings.
# Single letters are deck commands in rekordbox (H = Cue deck 2, N = Play deck 2, ...): type text
# only into a search box that has focus, never into the main window.
import os, re, sys, time
sys.path.insert(0, 'tools')
import ui

ACTIONS = {  # name: (command id, what it does)
    'play1': ('3006', 'deck 1 Play/Pause'), 'cue1': ('3007', 'deck 1 Cue (stopped: back to the cue point)'),
    'play2': ('3106', 'deck 2 Play/Pause'), 'cue2': ('3107', 'deck 2 Cue'),
    'load1': ('b129', 'load the selected track to deck 1'), 'load2': ('b12a', 'load the selected track to deck 2'),
    'loop32_1': ('3017', 'deck 1 32-beat loop (keeps the track playing)'),
    'loop16_1': ('3016', 'deck 1 16-beat loop'), 'autoloop1': ('30a5', 'deck 1 Auto Beat Loop on/off'),
    'reloop1': ('300c', 'deck 1 Exit/Reloop'), 'back16_1': ('30a3', 'deck 1 back 16 beats'),
    'fwd16_1': ('309c', 'deck 1 forward 16 beats'),
    'zoomin': ('3000', 'waveform zoom in'), 'zoomout': ('3001', 'waveform zoom out'), 'zoomreset': ('3002', 'reset zoom'),
    'search': ('7000', 'search tracks in Collection (focuses the search box)'),
    'searchlist': ('7003', 'search in the track list'),
}
VK = {'ctrl': 0x11, 'shift': 0x10, 'alt': 0x12, 'spacebar': 0x20, 'space': 0x20, 'return': 0x0D, 'escape': 0x1B,
      'tab': 0x09, 'cursor left': 0x25, 'cursor up': 0x26, 'cursor right': 0x27, 'cursor down': 0x28,
      'delete': 0x2E, 'backspace': 0x08, 'home': 0x24, 'end': 0x23, 'page up': 0x21, 'page down': 0x22,
      ';': 0xBA, ':': 0xBA, '=': 0xBB, ',': 0xBC, '-': 0xBD, '.': 0xBE, '/': 0xBF, '[': 0xDB, ']': 0xDD, "'": 0xDE}


def preset_file():
    base = os.path.join(os.environ['APPDATA'], 'Pioneer', 'rekordbox6')
    s = open(os.path.join(base, 'rekordbox3.settings'), encoding='utf-8', errors='replace').read()
    m = re.search(r'name="performaceKeyMapping" val="(\d+)"', s)
    if not m: sys.exit('no performaceKeyMapping in rekordbox3.settings')
    return os.path.join(base, 'KeyMappings', 'rekordbox_%s.mappings' % m.group(1))


def bindings():
    f = preset_file()
    s = re.sub(r'\s+', ' ', open(f, encoding='utf-8').read())
    out = {}
    for m in re.finditer(r'<MAPPING commandId="([0-9a-f]+)" description="[^"]*" key="([^"]*)"', s):
        out.setdefault(m.group(1), m.group(2))  # first binding wins
    return f, out


def vks(key):
    parts = [p.strip() for p in key.split(' + ')]
    codes = []
    for p in parts:
        lp = p.lower()
        if lp in VK: codes.append(VK[lp])
        elif re.fullmatch(r'f\d{1,2}', lp): codes.append(0x6F + int(lp[1:]))
        elif len(p) == 1 and p.isalnum(): codes.append(ord(p.upper()))
        else: sys.exit('cannot map key %r' % p)
    return codes


def press(codes):
    for c in codes: ui.u.keybd_event(c, 0, 0, 0); time.sleep(0.03)
    for c in reversed(codes): ui.u.keybd_event(c, 0, 2, 0); time.sleep(0.03)
    time.sleep(0.3)


def main():
    a = sys.argv[1:]
    f, b = bindings()
    if not a or a[0] == 'list':
        print('active preset:', f)
        for n, (cid, what) in ACTIONS.items():
            print('%-10s %-14s %s' % (n, b.get(cid, 'NOT BOUND'), what))
        return
    if a[0] != 'do': sys.exit('usage: rbkeys.py list | do [--here] ACTION...')
    names = a[1:]
    here = '--here' in names
    names = [n for n in names if n != '--here']
    if not here: ui.focus()
    for n in names:
        if n not in ACTIONS: sys.exit('unknown action %s (see: rbkeys.py list)' % n)
        cid = ACTIONS[n][0]
        if cid not in b: sys.exit('%s (command %s) is not bound in %s' % (n, cid, f))
        press(vks(b[cid]))
        print('pressed', n, '=', b[cid])


if __name__ == '__main__':
    main()
