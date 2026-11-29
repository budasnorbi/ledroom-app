# Fake StemMixer deck-state publisher: creates Local\StemMixerDeckState with the
# layout of src/deckstate.h and fills it with moving values, so the Node addon
# (node/) and tools/deckstate.py can be built and tested without rekordbox.
#
#   py tools/deckstate_mock.py [seconds]     publish for N seconds (default 60), Ctrl+C stops
#   py tools/deckstate_mock.py --check       only verify the ctypes layout against src/deckstate.h
#
# Deck 1 plays (position grows 1 s/s, BPM 124, Marianela's content ID 242355937),
# deck 2 is paused (Control, 122197998, BPM 130); the faders/EQ sweep slowly so a
# reader sees changes. Refuses while rekordbox + StemMixer publish (the writer
# mutex / lock is held); a StemMixer started while the mock runs stays read-only.
# macOS: the same block as POSIX shared memory /StemMixerDeckState (Python 3.13+).
import ctypes, math, os, re, sys, time

IS_WIN = sys.platform == 'win32'
if IS_WIN:
    import ctypes.wintypes as w
SHM_NAME = 'StemMixerDeckState'  # POSIX: kDeckStateShmName without the leading '/'

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class DeckState(ctypes.Structure):
    _pack_ = 8
    _layout_ = 'ms'  # the MSVC layout deckstate.h describes (same bytes with clang here)
    _fields_ = [('positionSec', ctypes.c_double), ('bpm', ctypes.c_double), ('pitchPercent', ctypes.c_double),
                ('contentId', ctypes.c_uint32), ('playing', ctypes.c_uint32),
                ('fader', ctypes.c_float), ('trim', ctypes.c_float), ('eqHi', ctypes.c_float),
                ('eqMid', ctypes.c_float), ('eqLow', ctypes.c_float), ('cfx', ctypes.c_float),
                ('stems', ctypes.c_float * 4), ('valid', ctypes.c_uint32)]


class DeckStateBlock(ctypes.Structure):
    _pack_ = 8
    _layout_ = 'ms'  # the MSVC layout deckstate.h describes (same bytes with clang here)
    _fields_ = [('magic', ctypes.c_uint32), ('version', ctypes.c_uint32), ('seq', ctypes.c_int32),
                ('deckCount', ctypes.c_uint32), ('crossfader', ctypes.c_float), ('validGlobal', ctypes.c_uint32),
                ('deck', DeckState * 4)]


def header():
    """Constants from src/deckstate.h, so this copy cannot drift silently."""
    src = open(os.path.join(ROOT, 'src', 'deckstate.h'), encoding='utf-8').read()
    size = int(re.search(r'sizeof\(DeckStateBlock\) == (\d+)', src).group(1))
    deck = int(re.search(r'sizeof\(DeckState\) == (\d+)', src).group(1))
    magic = int(re.search(r'kDeckStateMagic = (0x[0-9a-fA-F]+)', src).group(1), 16)
    ver = int(re.search(r'kDeckStateVersion = (\d+)', src).group(1))
    bits = {k: 1 << int(v) for k, v in re.findall(r'(kDsValid\w+) = 1u << (\d+)', src)}
    return size, deck, magic, ver, bits


def check():
    size, deck, magic, ver, bits = header()
    ok = ctypes.sizeof(DeckStateBlock) == size and ctypes.sizeof(DeckState) == deck
    print('layout: ctypes %d/%d, deckstate.h %d/%d -> %s' % (ctypes.sizeof(DeckStateBlock), ctypes.sizeof(DeckState),
                                                           size, deck, 'OK' if ok else 'MISMATCH'))
    return ok, magic, ver, bits


def posix_shm(create):
    """macOS: the segment as a SharedMemory (never unlinked by Python: track=False)."""
    from multiprocessing import shared_memory
    return shared_memory.SharedMemory(name=SHM_NAME, create=create, size=4096 if create else 0, track=False)


def create_view():
    """(address, keepalive) of a new 4096-byte block, or (None, message)."""
    if not IS_WIN:
        # the writer lock first (deckstate.h): readers only trust a locked block
        import fcntl
        d = os.path.expanduser('~/Library/Application Support/StemMixer')
        os.makedirs(d, exist_ok=True)
        lock = os.open(os.path.join(d, 'deckstate.lock'), os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.lockf(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return None, 'deckstate.lock is held (rekordbox with StemMixer running?): not publishing'
        try:
            shm = posix_shm(True)
        except FileExistsError:  # a dead writer's segment (the lock was free): reuse it
            shm = posix_shm(False)
        blk = DeckStateBlock.from_buffer(shm.buf)
        return ctypes.addressof(blk), [shm, blk, lock]
    k32 = ctypes.WinDLL('kernel32', use_last_error=True)
    k32.CreateMutexW.restype = w.HANDLE
    k32.CreateMutexW.argtypes = [ctypes.c_void_p, w.BOOL, w.LPCWSTR]
    k32.WaitForSingleObject.restype = w.DWORD
    k32.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
    k32.CloseHandle.argtypes = [w.HANDLE]
    k32.CreateFileMappingW.restype = w.HANDLE
    k32.CreateFileMappingW.argtypes = [w.HANDLE, ctypes.c_void_p, w.DWORD, w.DWORD, w.DWORD, w.LPCWSTR]
    k32.MapViewOfFile.restype = ctypes.c_void_p
    k32.MapViewOfFile.argtypes = [w.HANDLE, w.DWORD, w.DWORD, w.DWORD, ctypes.c_size_t]
    # The writer mutex first, as StemMixer does (deckstate.h): one writer per block.
    # Held until this process exits; a StemMixer starting meanwhile stays read-only,
    # and after we exit it takes the (then abandoned) mutex over.
    m = k32.CreateMutexW(None, False, 'Local\\StemMixerDeckStateWriter')
    if not m:
        return None, 'CreateMutex failed %d' % ctypes.get_last_error()
    if k32.WaitForSingleObject(m, 0) not in (0, 0x80):  # WAIT_OBJECT_0, WAIT_ABANDONED
        k32.CloseHandle(m)
        return None, 'Local\\StemMixerDeckStateWriter is held (rekordbox with StemMixer running?): not publishing'
    # An existing mapping without a writer is kept alive by a reader: reuse it
    # (main() makes seq even), like StemMixer does.
    h = k32.CreateFileMappingW(w.HANDLE(-1), None, 0x04, 0, 4096, 'Local\\StemMixerDeckState')
    if not h:
        k32.CloseHandle(m)
        return None, 'CreateFileMapping failed %d' % ctypes.get_last_error()
    view = k32.MapViewOfFile(h, 0x0002, 0, 0, 4096)
    if not view:
        k32.CloseHandle(h)
        k32.CloseHandle(m)
        return None, 'MapViewOfFile failed %d' % ctypes.get_last_error()
    return view, [h, m]


def main():
    ok, magic, ver, bits = check()
    if not ok:
        return 1
    if '--check' in sys.argv:
        return 0
    secs = float(next((a for a in sys.argv[1:] if not a.startswith('-')), 60))
    view, keep = create_view()
    if view is None:
        print(keep)
        return 1
    blk = DeckStateBlock.from_address(view)
    if blk.seq & 1:  # a reused block whose writer died mid-publish
        blk.seq += 1
    blk.magic, blk.version, blk.deckCount = magic, ver, 2
    deck_bits = sum(v for k, v in bits.items() if k != 'kDsValidCrossfader')
    t0 = time.time()
    print('publishing for %.0f s (Ctrl+C stops)' % secs, flush=True)
    try:
        while time.time() - t0 < secs:
            t = time.time() - t0
            blk.seq += 1  # odd: writing
            for i, (cid, bpm, playing) in enumerate(((242355937, 124.0, 1), (122197998, 130.0, 0))):
                d = blk.deck[i]
                d.positionSec = (12.5 + t) if playing else 3.0
                d.bpm, d.pitchPercent, d.contentId, d.playing = bpm, 0.0, cid, playing
                s = 0.5 + 0.5 * math.sin(t / 3 + i)
                d.fader, d.trim, d.eqHi, d.eqMid, d.eqLow, d.cfx = 1.0, 0.5, s, 0.5, 1 - s, 0.5
                d.stems[:] = [128 / 255] * 4
                d.valid = deck_bits
            blk.crossfader = 0.5 + 0.5 * math.sin(t / 5)
            blk.validGlobal = bits.get('kDsValidCrossfader', 1)
            blk.seq += 1  # even: done
            time.sleep(0.005)
    except KeyboardInterrupt:
        pass
    if not IS_WIN:  # the segment stays (as StemMixer's does); without the lock readers ignore it
        del blk
        os.close(keep.pop())  # releases the lock
        keep.pop()  # the ctypes view first: close() refuses while it exists
        keep[0].close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
