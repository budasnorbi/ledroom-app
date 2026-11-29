# Reader for the deck-state StemMixer publishes in Local\StemMixerDeckState
# (src/deckstate.h): one line per deck, invalid fields printed as '-'.
#
#   py tools/deckstate.py             one snapshot (exit 1 if the mapping is missing)
#   py tools/deckstate.py --watch     repeat every 200 ms until Ctrl+C
#   py tools/deckstate.py --all       print all four decks, not just the first deckCount
#
# The ctypes layout, the magic/version and the valid bits all come from
# tools/deckstate_mock.py, which reads them out of src/deckstate.h, so this
# reader cannot silently drift from the header.
#
# Offline check (no rekordbox needed): py tools/deckstate_mock.py 10 in one
# shell and this in another - deck 1's position grows 1 s/s, content IDs are
# 242355937 (Marianela) and 122197998 (Control).
#
# macOS: POSIX shared memory /StemMixerDeckState (kDeckStateShmName), Python 3.13+.
import ctypes, os, re, sys, time
sys.path.insert(0, 'tools')
from deckstate_mock import ROOT, DeckState, DeckStateBlock, header, IS_WIN, posix_shm

FILE_MAP_READ = 0x0004
if IS_WIN:
    import ctypes.wintypes as w
    k32 = ctypes.WinDLL('kernel32', use_last_error=True)
    k32.OpenFileMappingW.restype = w.HANDLE
    k32.OpenFileMappingW.argtypes = [w.DWORD, w.BOOL, w.LPCWSTR]
    k32.MapViewOfFile.restype = ctypes.c_void_p
    k32.MapViewOfFile.argtypes = [w.HANDLE, w.DWORD, w.DWORD, w.DWORD, ctypes.c_size_t]
_keep = []  # macOS: [SharedMemory, ctypes view] per open view


def _close_views():
    while _keep:
        shm_blk = _keep.pop()
        shm_blk.pop()  # the ctypes view first: close() refuses while it exists
        shm_blk[0].close()


import atexit
atexit.register(_close_views)


NAME = None


def writer_alive():
    """macOS: StemMixer holds an fcntl write lock on deckstate.lock while it
    publishes (deckstate.h); F_GETLK only asks, it never takes the lock."""
    import fcntl, struct
    path = os.path.expanduser('~/Library/Application Support/StemMixer/deckstate.lock')
    try:
        fd = os.open(path, os.O_RDONLY)
    except OSError:
        return False
    try:
        # macOS struct flock: off_t l_start, off_t l_len, pid_t l_pid, short l_type, short l_whence
        req = struct.pack('qqihh', 0, 0, 0, fcntl.F_WRLCK, os.SEEK_SET)
        l_type = struct.unpack('qqihh', fcntl.fcntl(fd, fcntl.F_GETLK, req))[3]
        return l_type != fcntl.F_UNLCK
    finally:
        os.close(fd)


def mapping_name():
    """The mapping name from src/deckstate.h, C escapes resolved."""
    global NAME
    if not IS_WIN:
        return '/StemMixerDeckState'
    if NAME is None:
        src = open(os.path.join(ROOT, 'src', 'deckstate.h'), encoding='utf-8').read()
        raw = re.search(r'kDeckStateMappingName\[\] = L"((?:[^"\\]|\\.)+)"', src).group(1)
        NAME = raw.replace('\\\\', '\\')
    return NAME


def open_view():
    """(view, error); view is the mapped DeckStateBlock, None when no publisher runs."""
    if not IS_WIN:
        if not writer_alive():
            return None, 2  # a segment may linger after rekordbox quit: only a locked one is live
        try:
            shm = posix_shm(False)
        except FileNotFoundError:
            return None, 2
        blk = DeckStateBlock.from_buffer(shm.buf)
        _keep.append([shm, blk])
        return ctypes.addressof(blk), 0
    h = k32.OpenFileMappingW(FILE_MAP_READ, False, mapping_name())
    if not h:
        return None, ctypes.get_last_error()
    view = k32.MapViewOfFile(h, FILE_MAP_READ, 0, 0, ctypes.sizeof(DeckStateBlock))
    if not view:
        return None, ctypes.get_last_error()
    return view, 0


def read_block(view):
    """Seqlock copy (deckstate.h): retry while seq is odd or changed during the copy."""
    seq = ctypes.c_int32.from_address(view + DeckStateBlock.seq.offset)
    snap = DeckStateBlock()
    for _ in range(1000):
        s1 = seq.value
        if s1 & 1:
            time.sleep(0)
            continue
        ctypes.memmove(ctypes.byref(snap), view, ctypes.sizeof(DeckStateBlock))
        if s1 == seq.value:
            return snap
        time.sleep(0)
    return None


def deck_line(i, d, bits):
    def f(field, name, spec='%.3f'):
        return (spec % field) if d.valid & bits[name] else '-'
    stems = ','.join('%.3f' % s for s in d.stems) if d.valid & bits['kDsValidStems'] else '-'
    return ('deck %d pos=%s bpm=%s pitch=%s play=%s id=%s fader=%s trim=%s eq=%s/%s/%s cfx=%s stems=%s valid=0x%x'
            % (i, f(d.positionSec, 'kDsValidPosition'), f(d.bpm, 'kDsValidBpm'),
               f(d.pitchPercent, 'kDsValidPitch', '%+.3f'), f(d.playing, 'kDsValidPlaying', '%d'),
               f(d.contentId, 'kDsValidContentId', '%d'), f(d.fader, 'kDsValidFader'), f(d.trim, 'kDsValidTrim'),
               f(d.eqHi, 'kDsValidEqHi'), f(d.eqMid, 'kDsValidEqMid'), f(d.eqLow, 'kDsValidEqLow'),
               f(d.cfx, 'kDsValidCfx'), stems, d.valid))


def print_snapshot(snap, bits, magic, ver, show_all):
    if snap.magic != magic:
        print('bad magic 0x%08x (expected 0x%08x): not a StemMixer deck block' % (snap.magic, magic))
        return 1
    if snap.version != ver:
        print('deck state version %d, this reader knows %d' % (snap.version, ver))
        return 1
    decks = len(snap.deck)
    n = snap.deckCount if 1 <= snap.deckCount <= decks else decks
    xf = '%.4f' % snap.crossfader if snap.validGlobal & bits.get('kDsValidCrossfader', 0) else '-'
    print('decks=%d crossfader=%s validGlobal=0x%x' % (snap.deckCount, xf, snap.validGlobal))
    for i in range(decks if show_all else n):
        print('  ' + deck_line(i + 1, snap.deck[i], bits))
    return 0


def main():
    size, deck, magic, ver, bits = header()
    assert size == ctypes.sizeof(DeckStateBlock) and deck == ctypes.sizeof(DeckState)
    watch = '--watch' in sys.argv
    show_all = '--all' in sys.argv
    missing = False
    try:
        while True:
            view, err = open_view()
            if not view:
                if not watch:
                    print('%s not mapped (error %d): start rekordbox with StemMixer or tools/deckstate_mock.py'
                          % (mapping_name(), err))
                    return 1
                if not missing:
                    print('%s not mapped (error %d): waiting for a publisher' % (mapping_name(), err), flush=True)
                missing = True
            else:
                missing = False
                snap = read_block(view)
                if not snap:
                    print('deck state never settled: the writer is stuck mid-update')
                    return 1
                if print_snapshot(snap, bits, magic, ver, show_all):
                    return 1
            if not watch:
                return 0
            print(flush=True)
            time.sleep(0.2)
    except KeyboardInterrupt:
        return 0


if __name__ == '__main__':
    sys.exit(main())
