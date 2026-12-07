# Watch what Crush (the unattended model) is doing, live, from its own session
# database (<repo root>/.crush/crush.db, opened read-only). One line per step: time, seconds
# since the previous step, reasoning (first line), tool call (name + short input),
# tool result (size, error flag).
#
#   py tools/crushwatch.py              follow the newest session (Ctrl+C stops)
#   py tools/crushwatch.py --sessions   list recent sessions (warns about parallel runs)
#   py tools/crushwatch.py --session ID follow one session (id prefix is enough)
#   py tools/crushwatch.py --last 30    print the last 30 steps of the newest session and exit
#
# Two sessions updated within the same minutes = two Crush runs in parallel on
# this repo (e.g. a loop started twice): they compete for the model server and
# for the working tree; stop one (tools/loop_stop.ps1).
import argparse, json, os, sqlite3, sys, time

DB = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), '.crush', 'crush.db')  # repo root


def conn():
    return sqlite3.connect('file:%s?mode=ro' % DB.replace('\\', '/'), uri=True, timeout=5)


def sessions(c, n=8):
    return c.execute("select id, title, message_count, created_at, updated_at, prompt_tokens, completion_tokens "
                     "from sessions order by updated_at desc limit ?", (n,)).fetchall()


def short(s, n=140):
    s = ' '.join(str(s).split())
    return s if len(s) <= n else s[:n - 3] + '...'


def describe(role, parts):
    out = []
    for p in parts:
        t, d = p.get('type'), p.get('data') or {}
        if t == 'reasoning' and d.get('thinking'):
            out.append('think: ' + short(d['thinking'].strip().splitlines()[0], 110))
        elif t == 'text' and d.get('text') and role == 'assistant':
            out.append('say: ' + short(d['text'], 140))
        elif t == 'tool_call':
            try:
                inp = json.loads(d.get('input') or '{}')
            except ValueError:
                inp = d.get('input')
            if isinstance(inp, dict):
                key = inp.get('command') or inp.get('file_path') or inp.get('pattern') or inp.get('path') or inp
                inp = short(key, 150) + (' @%s' % inp['offset'] if 'offset' in inp else '')
            out.append('CALL %s: %s' % (d.get('name'), inp))
        elif t == 'tool_result':
            content = d.get('content') or ''
            out.append('  -> %s %d chars%s: %s' % (d.get('name'), len(content), ' ERROR' if d.get('is_error') else '',
                                                    short(content, 90)))
        elif t == 'finish' and d.get('reason') not in ('stop', 'tool_use', None):
            out.append('finish: %s' % d.get('reason'))
    if role == 'user' and not out:
        out.append('(prompt)')
    return out


def print_rows(rows, prev_t):
    for _id, role, parts, created in rows:
        try:
            p = json.loads(parts)
        except ValueError:
            p = []
        dt = '' if prev_t is None else '+%3ds' % (created - prev_t)
        prev_t = created
        for i, line in enumerate(describe(role, p)):
            print('%s %5s %s' % (time.strftime('%H:%M:%S', time.localtime(created)) if i == 0 else ' ' * 8,
                                 dt if i == 0 else '', line), flush=True)
    return prev_t


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--sessions', action='store_true')
    ap.add_argument('--session')
    ap.add_argument('--last', type=int)
    a = ap.parse_args()
    if not os.path.exists(DB):
        sys.exit('no %s (has Crush run in this repo?)' % DB)
    c = conn()
    ss = sessions(c)
    if a.sessions:
        now = time.time()
        active = [s for s in ss if now - s[4] < 180]
        for sid, title, n, cr, up, pt, ct in ss:
            print('%s  %-50s %4d msgs  %s .. %s  %s' % (sid[:8], short(title, 50), n, time.strftime('%m-%d %H:%M', time.localtime(cr)),
                                                       time.strftime('%H:%M', time.localtime(up)),
                                                       'ACTIVE' if now - up < 180 else ''))
        if len(active) > 1:
            print('WARNING: %d sessions active at once - two Crush runs in parallel on this repo' % len(active))
        return 0
    sid = next((s[0] for s in ss if a.session and s[0].startswith(a.session)), None) if a.session else (ss[0][0] if ss else None)
    if not sid:
        sys.exit('no session')
    title = next(s[1] for s in ss if s[0] == sid) if any(s[0] == sid for s in ss) else sid
    print('session %s  %s' % (sid[:8], title), flush=True)
    q = "select id, role, parts, created_at from messages where session_id=? order by created_at, rowid"
    rows = c.execute(q, (sid,)).fetchall()
    if a.last:
        rows = rows[-a.last:]
        print_rows(rows, None)
        return 0
    seen = {r[0] for r in rows}
    prev_t = print_rows(rows[-10:], None)
    try:
        while True:
            time.sleep(2)
            rows = conn().execute(q, (sid,)).fetchall()
            new = [r for r in rows if r[0] not in seen]
            seen.update(r[0] for r in new)
            prev_t = print_rows(new, prev_t)
            # follow a newer session when the loop starts the next run
            latest = sessions(conn(), 1)
            if not a.session and latest and latest[0][0] != sid and time.time() - latest[0][3] < 60:
                sid = latest[0][0]
                seen = set()
                print('--- next run: session %s  %s' % (sid[:8], latest[0][1]), flush=True)
    except KeyboardInterrupt:
        return 0


if __name__ == '__main__':
    sys.exit(main())
