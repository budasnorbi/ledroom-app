"""Genre picker: a small local web app to listen to tracks and tag their genre with the keyboard.

Usage:
  python genre_picker.py            then open http://127.0.0.1:8765

Reads a copy of the rekordbox database (rekordbox itself is never changed by this app).
Your picks are saved after every key press to genres/genres-picked.json; stop and
restart any time, nothing is lost. Writing the picks into rekordbox (playlists and the
Genre field) is a separate step, done later with your OK.

Keys:
  1-9 / 0      pick the genre with that number and go to the next track
  Enter        accept the suggestion (Discogs or your old tag) and go to the next track
  Shift+Enter  accept the AudioMuse guess (learned from your picks; improves as you go)
  Space        play / pause
  D  B  O      jump to drop 1 / breakdown 1 / outro (from your hot cues)
  Left Right   back / forward 10 seconds
  Up Down      previous / next track without picking
  Backspace    remove the pick of this track
  U            mark / unmark this track as unsure (keeps your pick; review them later)
  Shift+1-9/0  hear a reference: a track you already picked as that genre, at its drop
               (press Shift+number again or Esc to go back)
"""
import json
import mimetypes
import os
import shutil
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "genres", "genres-picked.json")
DRAFT = os.path.join(HERE, "genres", "genres-draft.json")
FOLDERS = ("Warmup", "Building", "Peak", "Hard")
GENRES = ["Big Room", "Progressive", "House", "Tech House", "Bass House",
          "Future House", "Techno", "Trance", "Hard", "Other"]  # keys 1-9, 0
PORT = 8765


def load_tracks():
    from pyrekordbox import MasterDatabase
    from phrases import KIND_TO_SLOT
    live = os.path.join(os.environ["APPDATA"], "Pioneer", "rekordbox", "master.db")
    tmp = tempfile.mkdtemp(prefix="genre-picker-")
    for ext in ("", "-wal", "-shm"):
        if os.path.exists(live + ext):
            shutil.copy(live + ext, os.path.join(tmp, "master.db" + ext))
    db = MasterDatabase(path=os.path.join(tmp, "master.db"))
    draft = {}
    if os.path.exists(DRAFT):
        for g, ids in json.load(open(DRAFT, encoding="utf-8")).items():
            if g != "Unsorted":
                draft.update({str(i): g for i in ids})
    tracks = []
    for c in db.get_content().all():
        folder = os.path.basename(os.path.dirname(c.FolderPath or ""))
        if folder not in FOLDERS or not c.FolderPath or not os.path.exists(c.FolderPath):
            continue
        cues = {KIND_TO_SLOT[q.Kind]: q.InMsec / 1000 for q in c.Cues if q.Kind in KIND_TO_SLOT}
        old = c.Genre.Name.strip() if c.Genre and c.Genre.Name else ""
        tracks.append({"id": str(c.ID), "artist": (c.ArtistName or "").strip(), "title": (c.Title or "").strip(),
                       "folder": folder, "energy": (c.Commnt or "").strip(), "bpm": round((c.BPM or 0) / 100),
                       "old": old, "suggest": draft.get(str(c.ID), ""), "cues": cues, "path": c.FolderPath})
    db.close()
    shutil.rmtree(tmp, ignore_errors=True)
    # unsorted (no suggestion) first, then by folder and title
    tracks.sort(key=lambda t: (t["suggest"] != "", FOLDERS.index(t["folder"]), t["title"].lower()))
    return tracks


class Guesser:
    """AudioMuse-based genre guess, learned from your own picks (and the Discogs / old-tag suggestions).

    Retrained lazily after each pick, so it gets better the more tracks you pick."""

    def __init__(self, tracks):
        import numpy as np
        path = os.path.join(HERE, "genres", "audiomuse.npz")
        self.ok = os.path.exists(path)
        if not self.ok:
            return
        z = np.load(path)
        row = {str(i): k for k, i in enumerate(z["ids"])}
        e = z["emb"] - z["emb"].mean(0)
        _, _, vt = np.linalg.svd(e, full_matrices=False)
        feat = np.hstack([e @ vt[:30].T, z["clap"]])
        bpm = {t["id"]: t["bpm"] for t in tracks}
        self.ids = [t["id"] for t in tracks if t["id"] in row]
        X = np.array([np.append(feat[row[i]], bpm[i]) for i in self.ids], dtype=float)
        self.X = (X - X.mean(0)) / (X.std(0) + 1e-9)
        self.pos = {i: k for k, i in enumerate(self.ids)}
        self.suggest = {t["id"]: t["suggest"] for t in tracks}
        self.model, self.version = None, -1

    def guess(self, tid, picks, version):
        if not self.ok or tid not in self.pos:
            return None
        import numpy as np
        from sklearn.linear_model import LogisticRegression
        if version != self.version:
            y, w, rows = [], [], []
            for i in self.ids:
                p = picks.get(i)
                if p and p.get("genre") and not p.get("unsure"):
                    rows.append(self.pos[i]); y.append(p["genre"]); w.append(1.0 if p.get("auto") else 3.0)
                elif self.suggest.get(i) and not p:
                    rows.append(self.pos[i]); y.append(self.suggest[i]); w.append(1.0)
            self.model = None
            if len(set(y)) >= 2:
                self.model = LogisticRegression(C=0.3, max_iter=2000, class_weight="balanced").fit(self.X[rows], y, sample_weight=w)
            self.version = version
        if self.model is None:
            return None
        pr = self.model.predict_proba(self.X[[self.pos[tid]]])[0]
        top = np.argsort(pr)[::-1][:2]
        return [{"genre": str(self.model.classes_[k]), "p": round(float(pr[k]), 2)} for k in top]


PICK_VERSION = 0


def load_picks():
    return json.load(open(OUT, encoding="utf-8")) if os.path.exists(OUT) else {}


def save_picks(p):
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    tmp = OUT + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(p, f, ensure_ascii=False, indent=1)
    os.replace(tmp, OUT)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body, ctype="application/json; charset=utf-8"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/":
            return self.send(200, PAGE.encode("utf-8"), "text/html; charset=utf-8")
        if path == "/api/data":
            data = {"genres": GENRES, "picks": load_picks(),
                    "tracks": [{k: v for k, v in t.items() if k != "path"} for t in TRACKS]}
            return self.send(200, json.dumps(data, ensure_ascii=False).encode("utf-8"))
        if path.startswith("/api/guess/"):
            g = GUESS.guess(path[len("/api/guess/"):], load_picks(), PICK_VERSION)
            return self.send(200, json.dumps({"guess": g}).encode("utf-8"))
        if path.startswith("/audio/"):
            t = BY_ID.get(path[len("/audio/"):])  # only files of listed tracks are served
            if not t:
                return self.send(404, b"{}")
            return self.send_file(t["path"])
        self.send(404, b"{}")

    def send_file(self, fp):
        size = os.path.getsize(fp)
        ctype = mimetypes.guess_type(fp)[0] or "application/octet-stream"
        if fp.lower().endswith(".flac"):
            ctype = "audio/flac"
        start, end = 0, size - 1
        rng = self.headers.get("Range")
        if rng and rng.startswith("bytes="):
            a, _, b = rng[6:].partition("-")
            start = int(a) if a else 0
            end = int(b) if b else size - 1
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else:
            self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        with open(fp, "rb") as f:
            f.seek(start)
            left = end - start + 1
            try:
                while left > 0:
                    chunk = f.read(min(65536, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
            except (ConnectionResetError, BrokenPipeError, ConnectionAbortedError):
                pass

    def do_POST(self):
        if urlparse(self.path).path != "/api/pick":
            return self.send(404, b"{}")
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        picks = load_picks()
        tid, genre, unsure = str(body.get("id")), body.get("genre"), bool(body.get("unsure"))
        if tid not in BY_ID:
            return self.send(400, b'{"error":"unknown track"}')
        if genre not in GENRES:
            genre = ""
        if genre or unsure:
            picks[tid] = {"genre": genre, "unsure": unsure, "artist": BY_ID[tid]["artist"], "title": BY_ID[tid]["title"]}
        else:
            picks.pop(tid, None)
        save_picks(picks)
        global PICK_VERSION
        PICK_VERSION += 1
        self.send(200, json.dumps({"ok": True, "done": len(picks)}).encode("utf-8"))


PAGE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Genre Picker</title>
<style>
:root{--bg:#111316;--panel:#1b1e23;--line:#2b3038;--text:#e8eaed;--dim:#9aa3ad;--acc:#4f9dff;--ok:#3fbf7f;--warn:#e0a63a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.4 system-ui,Segoe UI,sans-serif}
main{max-width:1100px;margin:0 auto;padding:20px 16px;display:grid;grid-template-columns:1fr 320px;gap:20px}
@media(max-width:800px){main{grid-template-columns:1fr}}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:16px}
h1{font-size:13px;color:var(--dim);font-weight:500;margin:0 0 6px;text-transform:uppercase;letter-spacing:.05em}
#title{font-size:22px;font-weight:600;margin:4px 0}#artist{color:var(--dim);font-size:16px}
.meta{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}.pill{border:1px solid var(--line);border-radius:99px;padding:2px 10px;color:var(--dim);font-size:13px}
.pill b{color:var(--text);font-weight:600}.sug{border-color:var(--warn);color:var(--warn)}
.bar{position:relative;height:46px;background:#0c0e11;border-radius:6px;margin:14px 0 6px;cursor:pointer;overflow:hidden}
.fill{position:absolute;inset:0 auto 0 0;background:#24456e}.cue{position:absolute;top:0;bottom:0;width:2px}
.cue span{position:absolute;top:2px;left:3px;font-size:11px;font-weight:700}
.time{display:flex;justify-content:space-between;color:var(--dim);font-size:12px}
.genres{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin-top:16px}
.g{border:1px solid var(--line);border-radius:8px;padding:10px 6px;text-align:center;cursor:pointer;background:#15181c;user-select:none}
.g kbd{display:block;font-size:18px;font-weight:700;color:var(--acc)}.g.pick{background:var(--ok);border-color:var(--ok);color:#06140c}.g.pick kbd{color:#06140c}
.g.sugg{border-color:var(--warn)}
.help{color:var(--dim);font-size:13px;margin-top:14px}.help kbd{border:1px solid var(--line);border-radius:4px;padding:0 5px;color:var(--text)}
.prog{height:6px;background:#0c0e11;border-radius:3px;overflow:hidden;margin:8px 0}.prog div{height:100%;background:var(--ok)}
#list{max-height:70vh;overflow:auto;font-size:13px}.row{padding:5px 6px;border-radius:5px;cursor:pointer;display:flex;justify-content:space-between;gap:8px}
.row:hover{background:#22262c}.row.cur{background:#24456e}.row .gn{color:var(--ok);white-space:nowrap}.row .t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
select{background:#15181c;color:var(--text);border:1px solid var(--line);border-radius:6px;padding:4px}
#err{color:#ff7b72;font-size:13px;margin-top:8px}
</style></head><body><main>
<section class="card">
  <h1>Track <span id="pos"></span></h1>
  <div id="title"></div><div id="artist"></div>
  <div class="meta" id="meta"></div>
  <div class="bar" id="bar"><div class="fill" id="fill"></div></div>
  <div class="time"><span id="cur">0:00</span><span id="dur">0:00</span></div>
  <div id="guess" style="margin:10px 0 0;font-size:14px"></div><div id="hits" style="color:var(--dim);font-size:12px"></div><div id="err"></div><div id="refnote" style="color:var(--warn);font-size:13px;margin-top:6px"></div>
  <div class="genres" id="genres"></div>
  <div class="help"><kbd>1</kbd>–<kbd>0</kbd> pick + next · <kbd>Enter</kbd> accept suggestion · <kbd>Shift</kbd>+<kbd>Enter</kbd> accept AudioMuse guess · <kbd>Space</kbd> play/pause ·
  <kbd>D</kbd> drop · <kbd>B</kbd> breakdown · <kbd>O</kbd> outro · <kbd>←</kbd><kbd>→</kbd> 10 s ·
  <kbd>↑</kbd><kbd>↓</kbd> prev/next · <kbd>Backspace</kbd> clear pick · <kbd>U</kbd> unsure ·
  <kbd>Shift</kbd>+<kbd>1</kbd>–<kbd>0</kbd> hear a reference of that genre (again or <kbd>Esc</kbd> to go back)</div>
</section>
<aside class="card">
  <h1>Progress</h1><div id="count"></div><div class="prog"><div id="progbar"></div></div>
  <label style="color:var(--dim);font-size:13px">Show <select id="filter">
    <option value="todo">not picked yet</option><option value="all">all tracks</option><option value="auto">genre set automatically</option><option value="done">picked</option><option value="unsure">marked unsure</option></select></label>
  <div id="list" style="margin-top:10px"></div>
</aside></main>
<audio id="audio" preload="auto"></audio>
<script>
const A=document.getElementById('audio');let D,idx=0,view=[];
const CUE={1:['S','#9aa3ad'],2:['B','#e0a63a'],4:['D','#ff5d5d'],6:['B2','#e0a63a'],8:['D2','#ff5d5d'],5:['O','#4f9dff']};
const fmt=s=>isFinite(s)?Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0'):'0:00';
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function init(){D=await (await fetch('/api/data')).json();
  document.getElementById('genres').innerHTML=D.genres.map((g,i)=>`<div class="g" data-g="${esc(g)}"><kbd>${(i+1)%10}</kbd>${esc(g)}</div>`).join('');
  document.querySelectorAll('.g').forEach(e=>e.onclick=()=>pick(e.dataset.g));
  document.getElementById('filter').insertAdjacentHTML('beforeend',D.genres.map(g=>`<option value="g:${esc(g)}">picked as ${esc(g)}</option>`).join(''));
  document.getElementById('filter').onchange=()=>{buildView();renderList()};
  buildView();const first=view.findIndex(i=>!picked(D.tracks[i]));idx=view[first>=0?first:0]??0;load(true)}
const picked=t=>!!D.picks[t.id]?.genre;
function buildView(){const f=document.getElementById('filter').value;
  view=D.tracks.map((t,i)=>i).filter(i=>{const t=D.tracks[i],p=D.picks[t.id];
    if(f==='all')return true;if(f==='todo')return !picked(t);if(f==='done')return picked(t);
    if(f==='unsure')return !!p?.unsure;if(f==='auto')return !!p?.auto;return p?.genre===f.slice(2)})}
function load(play){const t=D.tracks[idx];if(!t)return;document.getElementById('err').textContent='';
  A.src='/audio/'+t.id;A.currentTime=0;
  A.onloadedmetadata=()=>{drawCues();const s=t.cues[4]??t.cues[2]??0;A.currentTime=Math.max(0,s-4);if(play)A.play().catch(()=>{})};
  A.onerror=()=>{document.getElementById('err').textContent='This file cannot be played in the browser (format not supported). Pick by name or skip with ↓.'};
  document.getElementById('title').textContent=t.title;document.getElementById('artist').textContent=t.artist;
  document.getElementById('pos').textContent=(idx+1)+' / '+D.tracks.length;
  document.getElementById('meta').innerHTML=[`<span class="pill">folder <b>${esc(t.folder)}</b></span>`,`<span class="pill"><b>${t.bpm}</b> BPM</span>`,
    t.energy?`<span class="pill">energy <b>${esc(t.energy)}</b></span>`:'',t.old?`<span class="pill">old tag <b>${esc(t.old)}</b></span>`:'',
    t.suggest?`<span class="pill sug">suggestion <b>${esc(t.suggest)}</b> (Enter)</span>`:''].join('');
  mark();renderList();showGuess()}
let GUESSED=null,HITS=[];
async function showGuess(){const t=D.tracks[idx],el=document.getElementById('guess');el.textContent='';GUESSED=null;
  try{const r=await (await fetch('/api/guess/'+t.id)).json();if(D.tracks[idx]!==t||!r.guess)return;GUESSED=r.guess;
    el.innerHTML='AudioMuse guess: '+r.guess.map((g,k)=>`<b style="color:${k?'var(--dim)':'#c58cff'}">${esc(g.genre)}</b> ${Math.round(g.p*100)}%`).join(' · ')+' <span style="color:var(--dim)">(Shift+Enter)</span>';
    document.querySelectorAll('.g').forEach(e=>e.style.boxShadow=e.dataset.g===r.guess[0].genre?'inset 0 -3px 0 #c58cff':'')}catch(e){}}
function drawCues(){const t=D.tracks[idx],bar=document.getElementById('bar');bar.querySelectorAll('.cue').forEach(e=>e.remove());
  for(const[s,sec]of Object.entries(t.cues)){if(!CUE[s]||!A.duration)continue;const e=document.createElement('div');e.className='cue';
    e.style.left=(100*sec/A.duration)+'%';e.style.background=CUE[s][1];e.innerHTML=`<span style="color:${CUE[s][1]}">${CUE[s][0]}</span>`;bar.appendChild(e)}}
function mark(){const t=D.tracks[idx],p=D.picks[t.id]?.genre;
  document.getElementById('pos').textContent=(idx+1)+' / '+D.tracks.length+(D.picks[t.id]?.unsure?'  · marked unsure':'');
  document.querySelectorAll('.g').forEach(e=>{e.classList.toggle('pick',e.dataset.g===p);e.classList.toggle('sugg',e.dataset.g===t.suggest)});
  const n=D.tracks.filter(picked).length;document.getElementById('count').textContent=n+' of '+D.tracks.length+' picked';
  document.getElementById('progbar').style.width=(100*n/D.tracks.length)+'%'}
function renderList(){const L=document.getElementById('list');
  L.innerHTML=view.map(i=>{const t=D.tracks[i],p=D.picks[t.id]?.genre||'';
    const u=D.picks[t.id]?.unsure?' ?':'';
    return `<div class="row ${i===idx?'cur':''}" data-i="${i}"><span class="t">${esc(t.artist?t.artist+' – ':'')}${esc(t.title)}</span><span class="gn">${esc(p)}${u}</span></div>`}).join('');
  L.querySelectorAll('.row').forEach(r=>r.onclick=()=>{idx=+r.dataset.i;load(true)});
  L.querySelector('.cur')?.scrollIntoView({block:'nearest'})}
async function save(t,g,u){
  const r=await fetch('/api/pick',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:t.id,genre:g,unsure:u})});
  if(!r.ok){document.getElementById('err').textContent='Saving failed — is genre_picker.py still running?';return false}
  if(g||u)D.picks[t.id]={genre:g,unsure:u};else delete D.picks[t.id];return true}
async function pick(g){if(REF)back();const t=D.tracks[idx],u=g?!!D.picks[t.id]?.unsure:false;
  if(g&&GUESSED){HITS.push(GUESSED[0].genre===g);HITS=HITS.slice(-30);const h=HITS.filter(Boolean).length;
    document.getElementById('hits').textContent=`AudioMuse guess matched your pick ${h} of the last ${HITS.length}`}
  if(!await save(t,g,u))return;mark();if(g)step(1);else renderList()}
async function toggleUnsure(){if(REF)back();const t=D.tracks[idx],p=D.picks[t.id];
  if(await save(t,p?.genre||'',!p?.unsure)){mark();renderList()}}
let REF=null;
function reference(g){if(REF&&REF.g===g){back();return}
  const pool=D.tracks.filter((t,i)=>i!==(REF?REF.idx:idx)&&(D.picks[t.id]?.genre===g&&!D.picks[t.id]?.unsure));
  const alt=pool.length?pool:D.tracks.filter((t,i)=>i!==idx&&t.suggest===g);
  if(!alt.length){document.getElementById('refnote').textContent='No track picked as '+g+' yet.';return}
  const r=alt[Math.floor(Math.random()*alt.length)];
  if(!REF)REF={idx,time:A.currentTime};REF.g=g;
  A.src='/audio/'+r.id;A.onerror=null;A.onloadedmetadata=()=>{A.currentTime=Math.max(0,(r.cues[4]??30)-4);A.play().catch(()=>{})};
  document.getElementById('refnote').textContent=`Reference ${g}: ${r.artist?r.artist+' – ':''}${r.title}  (${pool.length?'your pick':'suggestion'}) — Shift+number again or Esc to go back`}
function back(){if(!REF)return;const {idx:i,time}=REF;REF=null;document.getElementById('refnote').textContent='';idx=i;
  const t=D.tracks[idx];A.src='/audio/'+t.id;A.onloadedmetadata=()=>{drawCues();A.currentTime=time;A.play().catch(()=>{})}}
function step(d){const k=view.indexOf(idx);const n=k<0?view[0]:view[Math.min(view.length-1,Math.max(0,k+d))];if(n!==undefined){idx=n;load(true)}}
function jump(s){const t=D.tracks[idx];if(t.cues[s]!==undefined){A.currentTime=t.cues[s];A.play()}}
A.ontimeupdate=()=>{document.getElementById('fill').style.width=(100*A.currentTime/(A.duration||1))+'%';
  document.getElementById('cur').textContent=fmt(A.currentTime);document.getElementById('dur').textContent=fmt(A.duration)};
document.getElementById('bar').onclick=e=>{const r=e.currentTarget.getBoundingClientRect();A.currentTime=(e.clientX-r.left)/r.width*A.duration};
document.addEventListener('keydown',e=>{if(e.target.tagName==='SELECT')return;const k=e.key;
  const dg=/^Digit([0-9])$/.exec(e.code)||/^Numpad([0-9])$/.exec(e.code);
  if(dg&&e.shiftKey){const g=D.genres[(+dg[1]+9)%10];if(g)reference(g)}
  else if(dg){const g=D.genres[(+dg[1]+9)%10];if(g)pick(g)}
  else if(k==='Escape')back();
  else if(k==='u'||k==='U')toggleUnsure();
  else if(k==='Enter'&&e.shiftKey){if(GUESSED)pick(GUESSED[0].genre)}
  else if(k==='Enter'){const s=D.tracks[idx].suggest;if(s)pick(s)}
  else if(k===' '){A.paused?A.play():A.pause()}
  else if(k==='ArrowRight')A.currentTime+=10;else if(k==='ArrowLeft')A.currentTime-=10;
  else if(k==='ArrowDown'){if(REF)back();step(1)}else if(k==='ArrowUp'){if(REF)back();step(-1)}
  else if(k==='Backspace')pick('');
  else if(k==='d'||k==='D')jump(4);else if(k==='b'||k==='B')jump(2);else if(k==='o'||k==='O')jump(5);
  else return;e.preventDefault()});
init();
</script></body></html>"""

if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    TRACKS = load_tracks()
    BY_ID = {t["id"]: t for t in TRACKS}
    # tracks that already have a genre (Discogs or your old tag) get it automatically,
    # so only the unknown ones need picking; they stay reviewable with the filter
    picks = load_picks()
    auto = 0
    for t in TRACKS:
        if t["suggest"] and t["id"] not in picks:
            picks[t["id"]] = {"genre": t["suggest"], "unsure": False, "auto": True, "artist": t["artist"], "title": t["title"]}
            auto += 1
    if auto:
        save_picks(picks)
        print(f"{auto} tracks got their genre from Discogs / your old tag automatically")
    GUESS = Guesser(TRACKS)
    if not GUESS.ok:
        print("no genres/audiomuse.npz: AudioMuse guesses are off")
    print(f"{len(TRACKS)} tracks, {len(load_picks())} already picked")
    print(f"open http://127.0.0.1:{PORT}  (Ctrl+C to stop)", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
