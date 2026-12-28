"""Analyses the packed songs beside it (songs/<id>), some at once on each graphics card, into
results/<id>: deep.json and the four stems as FLAC. Songs that are done are skipped."""
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
SONGS, RESULTS = os.path.join(HERE, "songs"), os.path.join(HERE, "results")
MUSIC = "/music"


def key(folder, name):
    """A sync can change the case and how accents are written."""
    return unicodedata.normalize("NFC", f"{folder}/{name}").casefold()


def music_files(root):
    """Every file below root by its folder and name."""
    found = {}
    for folder, _, names in os.walk(root):
        for name in names:
            found.setdefault(key(os.path.basename(folder), name), []).append(os.path.join(folder, name))
    return found


def find_audio(source, music):
    """The packed song, else the same file among this computer's own songs."""
    packed = [n for n in os.listdir(source) if n.startswith("audio.") and not n.endswith(".part")]
    if packed:
        return os.path.join(source, packed[0])
    with open(os.path.join(source, "source.json"), encoding="utf-8") as f:
        wanted = json.load(f)
    name = f"{wanted['folder']}/{wanted['name']}"
    files = music.get(key(wanted["folder"], wanted["name"]), [])
    if not files:
        raise RuntimeError(f"not in the music folder: {name}")
    for file in files:
        if os.path.getsize(file) == wanted["size"]:
            return file
    raise RuntimeError(f"another version in the music folder (size differs), sync it again: {name}")


def analyse(song_id, card, audio):
    source = os.path.join(SONGS, song_id)
    with tempfile.TemporaryDirectory() as work:
        with open(os.path.join(source, "song.json"), encoding="utf-8") as f:
            song = json.load(f)
        song["path"] = audio
        song_file, out = os.path.join(work, "song.json"), os.path.join(work, "out")
        os.mkdir(out)
        with open(song_file, "w") as f:
            json.dump(song, f)
        env = {**os.environ, "CUDA_VISIBLE_DEVICES": str(card), "SHOW_GEN_STEMS": out, "PYTHONUTF8": "1"}
        run = subprocess.run([sys.executable, os.path.join(HERE, "deep_analyse.py"), song_file,
                              os.path.join(out, "deep.json"), work], env=env, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, text=True, errors="replace")
        if run.returncode:
            raise RuntimeError(run.stdout.strip()[-2000:])
        # renamed into place: a folder in results is a whole one
        part = os.path.join(RESULTS, f"{song_id}.part")
        shutil.rmtree(part, ignore_errors=True)
        shutil.copytree(out, part)
        os.rename(part, os.path.join(RESULTS, song_id))


def write_failed(failed):
    with open(os.path.join(HERE, "failed.txt"), "w", encoding="utf-8") as f:
        f.write("\n\n".join(f"== {song_id}\n{error}" for song_id, error in failed.items()))


def main():
    try:
        cards = len(subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True).stdout.splitlines())
    except FileNotFoundError:
        cards = 0
    if not cards:
        sys.exit("No NVIDIA card seen in here: is the NVIDIA container toolkit installed?")
    os.makedirs(RESULTS, exist_ok=True)
    todo, failed, music = queue.Queue(), {}, music_files(MUSIC)
    for song_id in sorted(os.listdir(SONGS)):
        # song.json is packed last: without it the song is not whole yet
        if os.path.exists(os.path.join(SONGS, song_id, "song.json")) and not os.path.exists(os.path.join(RESULTS, song_id)):
            try:
                todo.put((song_id, find_audio(os.path.join(SONGS, song_id), music)))
            except Exception as e:
                failed[song_id] = str(e)
    if failed:
        print(f"{len(failed)} songs not found, all in failed.txt:", *list(failed.values())[:5], sep="\n  ", flush=True)
        write_failed(failed)
    total, started, count, lock = todo.qsize(), time.time(), [0], threading.Lock()
    per_card = int(os.environ.get("PER_CARD", 2))
    print(f"{total} songs to analyse on {cards} cards, {per_card} at once on each", flush=True)

    def work(card):
        while True:
            try:
                song_id, audio = todo.get_nowait()
            except queue.Empty:
                return
            error = None
            try:
                analyse(song_id, card, audio)
            except Exception as e:  # one bad song must not stop the others
                error = str(e)
            with lock:
                count[0] += 1
                left = (time.time() - started) / count[0] * (total - count[0]) / 60
                if error:
                    failed[song_id] = error
                print(f"{count[0]}/{total} {song_id} {'FAILED' if error else 'ok'}, about {left:.0f} min left", flush=True)

    threads = [threading.Thread(target=work, args=(card,)) for _ in range(per_card) for card in range(cards)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    write_failed(failed)
    print(f"done, {len(failed)} failed" + (": see failed.txt. Run again to try them again" if failed else ""))


if __name__ == "__main__":
    main()
