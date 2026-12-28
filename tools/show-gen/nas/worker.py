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

HERE = os.path.dirname(os.path.abspath(__file__))
SONGS, RESULTS = os.path.join(HERE, "songs"), os.path.join(HERE, "results")


def analyse(song_id, card):
    source = os.path.join(SONGS, song_id)
    with tempfile.TemporaryDirectory() as work:
        with open(os.path.join(source, "song.json"), encoding="utf-8") as f:
            song = json.load(f)
        song["path"] = next(os.path.join(source, n) for n in os.listdir(source) if n.startswith("audio."))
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


def main():
    try:
        cards = len(subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True).stdout.splitlines())
    except FileNotFoundError:
        cards = 0
    if not cards:
        sys.exit("No NVIDIA card seen in here: is the NVIDIA container toolkit installed?")
    os.makedirs(RESULTS, exist_ok=True)
    todo = queue.Queue()
    for song_id in sorted(os.listdir(SONGS)):
        # song.json is packed last: without it the song is not whole yet
        if os.path.exists(os.path.join(SONGS, song_id, "song.json")) and not os.path.exists(os.path.join(RESULTS, song_id)):
            todo.put(song_id)
    total, started, failed, count, lock = todo.qsize(), time.time(), {}, [0], threading.Lock()
    per_card = int(os.environ.get("PER_CARD", 2))
    print(f"{total} songs to analyse on {cards} cards, {per_card} at once on each", flush=True)

    def work(card):
        while True:
            try:
                song_id = todo.get_nowait()
            except queue.Empty:
                return
            error = None
            try:
                analyse(song_id, card)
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
    with open(os.path.join(HERE, "failed.txt"), "w", encoding="utf-8") as f:
        f.write("\n\n".join(f"== {song_id}\n{error}" for song_id, error in failed.items()))
    print(f"done, {len(failed)} failed" + (": see failed.txt. Run again to try them again" if failed else ""))


if __name__ == "__main__":
    main()
