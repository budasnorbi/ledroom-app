# Live verification of StemMixer's request playlist channel (plan
# 2026-12-01_request-playlist.md) against a running rekordbox: commands go only
# through \\.\pipe\StemMixerRequests (macOS: requests.sock next to the ini), the
# results are read back from master.db (read-only, pyrekordbox) and the log.
# No mouse, no memory reads or writes.
#
#   py tools/request_check.py --playlist "Party Requests"
#        rekordbox + StemMixer running, [Requests] Pipe=1, the playlist exists
#        (a normal one; create it in rekordbox once).
#   --track <content id>   a collection track with hot cues for the "already in
#                          the collection" check (default: the first one found)
#   --fresh                a new tone file each run (a new collection entry each
#                          run); default reuses one file, so only the first run
#                          checks a real import of a new file
#   --protocol-only        PING and the error replies, no ADD that changes rekordbox
#
# Exit 0 only if every check PASSes. INFO lines are findings, not failures.
# Output also goes to work/live/request-<time>.txt.
import argparse, math, os, struct, sys, time, wave

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import replay  # ini / log paths, IS_MAC

LINES = []
PIPE = r'\\.\pipe\StemMixerRequests'
SOCK = os.path.join(os.path.dirname(replay.stemmixer_ini()), 'requests.sock') if replay.IS_MAC else None


def out(s=''):
    print(s, flush=True)
    LINES.append(s)


class Checks:
    def __init__(self):
        self.n_pass = self.n_fail = 0

    def check(self, ok, name, detail=''):
        out('%s %-34s %s' % ('PASS' if ok else 'FAIL', name, detail))
        if ok:
            self.n_pass += 1
        else:
            self.n_fail += 1
        return ok

    def info(self, name, detail):
        out('INFO %-34s %s' % (name, detail))


# ---- the channel -------------------------------------------------------------

def command(line, timeout=70):
    """One command line -> StemMixer's one reply line (a fresh connection per command)."""
    data = (line + '\n').encode('utf-8')
    if replay.IS_MAC:
        import socket
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(timeout)
        s.connect(SOCK)
        s.sendall(data)
        buf = b''
        while b'\n' not in buf:
            chunk = s.recv(4096)
            if not chunk:
                break
            buf += chunk
        s.close()
    else:
        end = time.time() + 10
        while True:  # the pipe has one instance: wait while another client holds it
            try:
                f = open(PIPE, 'r+b', buffering=0)
                break
            except OSError:
                if time.time() > end:
                    raise
                time.sleep(0.2)
        with f:
            f.write(data)
            buf = b''
            while b'\n' not in buf:
                chunk = f.read(1)
                if not chunk:
                    break
                buf += chunk
    return buf.split(b'\n')[0].decode('utf-8', 'replace').strip()


# ---- master.db (read-only) ---------------------------------------------------

_db = None


def db():
    """pyrekordbox MasterDatabase (imported without tools/ on the path: no tools/ module may shadow a stdlib one)."""
    global _db
    if _db:
        return _db
    import logging, warnings
    warnings.filterwarnings('ignore')
    logging.disable(logging.WARNING)
    saved = sys.path[:]
    sys.path[:] = [p for p in sys.path if os.path.abspath(p or '.') != HERE]
    if getattr(sys.modules.get('glob'), '__file__', '').startswith(HERE):
        del sys.modules['glob']
    try:
        from pyrekordbox import MasterDatabase
    finally:
        sys.path[:] = saved
    _db = MasterDatabase()
    return _db


def q(sql, **params):
    """Rows of a read query on a fresh connection (sees what rekordbox wrote since)."""
    from sqlalchemy import text
    with db().engine.connect() as c:
        return [tuple(r) for r in c.execute(text(sql), params)]


def norm(p):
    return p.replace('\\', '/').casefold()


def contents_for(path):
    """djmdContent IDs (not deleted) whose FolderPath is this file. Compared in Python:
    SQLite's lower() only folds ASCII, so "RÜFÜS" never matched and the check passed empty."""
    want = norm(path)
    rows = q('select ID, FolderPath from djmdContent where rb_local_deleted = 0')
    return [r[0] for r in rows if norm(r[1]) == want]


def playlist_id(name):
    rows = q('select ID from djmdPlaylist where rb_local_deleted = 0 and Attribute = 0 and Name = :n order by Seq', n=name)
    return rows[0][0] if rows else None


def in_playlist(pid, cid):
    return q('select count(*) from djmdSongPlaylist where rb_local_deleted = 0 and PlaylistID = :p and ContentID = :c',
             p=str(pid), c=str(cid))[0][0]


def cue_count(cid):
    return q('select count(*) from djmdCue where rb_local_deleted = 0 and ContentID = :c', c=str(cid))[0][0]


def wait_for(fn, seconds=30, step=0.5):
    end = time.time() + seconds
    while True:
        v = fn()
        if v or time.time() > end:
            return v
        time.sleep(step)


# ---- test files --------------------------------------------------------------

def tone_file(fresh):
    """A short 440 Hz WAV in ~/Music/StemMixer request check (rekordbox keeps referring to it)."""
    folder = os.path.join(os.path.expanduser('~'), 'Music', 'StemMixer request check')
    os.makedirs(folder, exist_ok=True)
    name = 'request check %s.wav' % time.strftime('%Y%m%d-%H%M%S') if fresh else 'request check tone.wav'
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        rate, secs = 44100, 20
        with wave.open(path, 'wb') as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(rate)
            frames = bytearray()
            for i in range(rate * secs):
                v = int(8000 * math.sin(2 * math.pi * 440 * i / rate))
                frames += struct.pack('<hh', v, v)
            w.writeframes(bytes(frames))
    return path


def log_size():
    try:
        return os.path.getsize(replay.stemmixer_log())
    except OSError:
        return 0


def log_since(offset):
    try:
        with open(replay.stemmixer_log(), 'rb') as f:
            f.seek(offset)
            return f.read().decode('utf-8', 'replace').splitlines()
    except OSError:
        return []


# ---- the checks --------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--playlist', default='Party Requests')
    ap.add_argument('--track', help='content ID of a collection track with hot cues')
    ap.add_argument('--fresh', action='store_true')
    ap.add_argument('--protocol-only', action='store_true')
    args = ap.parse_args()
    c = Checks()
    log0 = log_size()
    out('request playlist check %s, playlist "%s"' % (time.strftime('%Y-%m-%d %H:%M:%S'), args.playlist))

    # protocol
    try:
        r = command('PING', timeout=10)
    except OSError as e:
        c.check(False, 'PING', 'no channel (%s): rekordbox + StemMixer running, [Requests] Pipe=1?' % e)
        return finish(c)
    c.check(r.startswith('OK StemMixer '), 'PING', r)
    c.check(command('HELLO') == 'ERR unknown command', 'unknown command', command('HELLO'))
    c.check(command('ADD no tab here').startswith('ERR usage'), 'ADD without a tab', command('ADD no tab here'))
    missing = os.path.join(os.path.expanduser('~'), 'Music', 'StemMixer request check', 'does not exist.mp3')
    c.check(command('ADD %s\t%s' % (args.playlist, missing)) == 'ERR file not found', 'ADD missing file')
    c.check(command('ADD %s\t%s' % (args.playlist, os.path.abspath(__file__))) == 'ERR not an audio file',
            'ADD non-audio file')
    tone = tone_file(args.fresh)
    r = command('ADD %s\t%s' % ('StemMixer no such playlist 4711', tone))
    c.check(r in ('ERR playlist not found', 'ERR library protection is on'), 'ADD unknown playlist', r)
    if r == 'ERR library protection is on':
        out('Library Protection is on: turn it off for the ADD checks')
        return finish(c)
    if args.protocol_only:
        return finish(c)

    pid = playlist_id(args.playlist)
    if not c.check(pid is not None, 'playlist exists', '"%s" -> %s' % (args.playlist, pid)):
        out('create a normal playlist "%s" in rekordbox, then run again' % args.playlist)
        return finish(c)

    # a file: new to the collection on the first (or a --fresh) run
    before = contents_for(tone)
    r = command('ADD %s\t%s' % (args.playlist, tone))
    c.check(r.startswith('OK %s ' % pid), 'ADD tone file', r)
    ids = wait_for(lambda: contents_for(tone))
    c.check(len(ids) == 1, 'tone file in the collection once',
            '%s (%s before)' % (ids, 'new import' if not before else 'already there'))
    if ids:
        c.check(wait_for(lambda: in_playlist(pid, ids[0])) >= 1, 'tone file in the playlist',
                'content %s, %d entr(ies)' % (ids[0], in_playlist(pid, ids[0])))

    # a track already in the collection, with hot cues: must join the playlist and keep its cues
    track = args.track
    if not track:
        rows = q('select c.ID, c.FolderPath from djmdContent c where c.rb_local_deleted = 0 and '
                 '(select count(*) from djmdCue k where k.ContentID = c.ID and k.rb_local_deleted = 0) > 0 '
                 'order by c.ID limit 50')
        rows = [r for r in rows if os.path.exists(r[1]) and not in_playlist(pid, r[0])]
        track = rows[0][0] if rows else None
    if not track:
        c.check(False, 'collection track with cues', 'none found (give --track <content id>)')
        return finish(c)
    path = q('select FolderPath from djmdContent where ID = :i', i=str(track))[0][0]
    cues, entries, copies = cue_count(track), in_playlist(pid, track), len(contents_for(path))
    out('existing track: content %s, %d cue(s), %d playlist entr(ies) before: %s' % (track, cues, entries, path))
    r = command('ADD %s\t%s' % (args.playlist, path))
    c.check(r.startswith('OK %s ' % pid), 'ADD collection track', r)
    joined = wait_for(lambda: in_playlist(pid, track) > entries, seconds=20)
    c.check(joined, 'collection track joined the playlist',
            '%d -> %d entr(ies)%s' % (entries, in_playlist(pid, track),
                                      '' if joined else ' (import skips existing tracks: plan task P1)'))
    after = len(contents_for(path))
    c.check(copies == 1 and after == 1, 'no second collection entry', '%d -> %d' % (copies, after))
    c.check(cue_count(track) == cues, 'cues kept', '%d -> %d' % (cues, cue_count(track)))

    # a track already in the playlist must be answered without the importer: rekordbox's
    # "duplicates being added to the playlist - Add / Skip" dialog would block its message thread
    n = in_playlist(pid, track)
    r = command('ADD %s\t%s' % (args.playlist, path), timeout=20)
    c.check(r == 'OK %s already' % pid, 'second ADD answered "already"', r)
    time.sleep(2)
    c.check(in_playlist(pid, track) == n, 'second ADD added nothing', '%d -> %d entr(ies)' % (n, in_playlist(pid, track)))
    if not replay.IS_MAC:  # Windows paths ignore case: the same file in upper case is still "already"
        r = command('ADD %s\t%s' % (args.playlist, path.upper()), timeout=20)
        c.check(r == 'OK %s already' % pid, 'ADD in other case answered "already"', r)
    c.check(command('PING', timeout=10).startswith('OK'), 'rekordbox still answers (no dialog)')

    # the log
    lines = log_since(log0)
    added = [l for l in lines if 'requests: added' in l]
    c.check(len(added) >= 1, 'log: "requests: added" for the imports', '%d line(s)' % len(added))
    bad = [l for l in lines if any(w in l for w in ('unexpected', 'failed', 'crash'))]
    c.check(not bad, 'log: no unexpected/failed', bad[0] if bad else '')
    return finish(c)


def finish(c):
    out('%d passed, %d failed' % (c.n_pass, c.n_fail))
    os.makedirs('work/live', exist_ok=True)
    name = 'work/live/request-%s.txt' % time.strftime('%Y%m%d-%H%M%S')
    with open(name, 'w', encoding='utf-8') as f:
        f.write('\n'.join(LINES) + '\n')
    print('->', name)
    return 0 if c.n_fail == 0 else 1


if __name__ == '__main__':
    sys.exit(main())
