"""Section analysis with SongFormer (newer than All-In-One), saved for the hot cue predictor.

Usage (with the SongFormer environment):
  .venv-sf/Scripts/python sf_analyze.py <file list .txt> [more lists ...]

For each audio file it writes ai-cache/sf/<name>.npz with
  fps        frames per second of the curves below (8.333)
  boundary   probability of a section boundary per frame
  func       probability of each section label per frame (frames x 8), order = LABELS
  seg_start, seg_label   SongFormer's own section list (seconds, label name)
Already-analysed files are skipped. The inference loop follows
third_party/SongFormer/src/SongFormer/infer/infer.py.
"""
import importlib
import math
import os
import sys
import time
import types

HERE = os.path.dirname(os.path.abspath(__file__))
SF = os.path.join(HERE, "third_party", "SongFormer", "src", "SongFormer")
CACHE = os.path.join(HERE, "ai-cache", "sf")
LABELS = ["intro", "verse", "chorus", "bridge", "inst", "outro", "silence", "pre-chorus"]
LABEL_IDS = [0, 1, 2, 3, 4, 5, 6, 26]
SR = 24000
FPS = 8.333
# Optional settings through environment variables (used by the NAS bundle, see nas-bundle/run.sh):
#   SF_CACHE  output folder                      SF_AUDIO  folder holding the audio (list paths are reduced to file names)
#   SF_MUQ    local folder with the MuQ weights  SF_SHARD  "i/n": analyse only every n-th file, starting at i (one per GPU)
#   SF_HALF   1 = half precision (less memory, but some tracks fail; off by default)
HALF = os.environ.get("SF_HALF", "0") == "1"
CACHE = os.path.abspath(os.environ.get("SF_CACHE", CACHE))
AUDIO = os.environ.get("SF_AUDIO")
AUDIO = os.path.abspath(AUDIO) if AUDIO else None
MUQ = os.environ.get("SF_MUQ")
MUQ = os.path.abspath(MUQ) if MUQ else "OpenMuQ/MuQ-large-msd-iter"
SHARD = os.environ.get("SF_SHARD")
WIN = 420  # seconds per window, as in the SongFormer inference script


def load_models(device):
    import torch
    from ema_pytorch import EMA
    from muq import MuQ
    from musicfm.model.musicfm_25hz import MusicFM25Hz
    from omegaconf import OmegaConf
    from safetensors.torch import load_file

    muq = MuQ.from_pretrained(MUQ).to(device).eval()
    musicfm = MusicFM25Hz(is_flash=False, stat_path=os.path.join("ckpts", "MusicFM", "msd_stats.json"),
                          model_path=os.path.join("ckpts", "MusicFM", "pretrained_msd.pt")).to(device).eval()
    hp = OmegaConf.load(os.path.join("configs", "SongFormer.yaml"))
    model = importlib.import_module("models.SongFormer").Model(hp)
    ema = EMA(model, include_online_model=False)
    ema.load_state_dict(load_file(os.path.join("ckpts", "SongFormer.safetensors"), device="cpu"))
    model.load_state_dict(ema.ema_model.state_dict())
    return muq, musicfm, model.to(device).eval(), hp


def analyse(path, models, device):
    import librosa
    import numpy as np
    import torch
    from dataset.label2id import DATASET_ID_ALLOWED_LABEL_IDS, DATASET_LABEL_TO_DATASET_ID
    from postprocessing.functional import postprocess_functional_structure

    muq, musicfm, model, hp = models
    num_classes = 128
    ds = DATASET_LABEL_TO_DATASET_ID["SongForm-HX-8Class"]
    mask = np.ones(num_classes, dtype=bool)
    mask[DATASET_ID_ALLOWED_LABEL_IDS[ds]] = False
    wav, _ = librosa.load(path, sr=SR)
    audio = torch.tensor(wav).to(device)
    total_frames = math.ceil(((audio.shape[0] // SR) // WIN * WIN + WIN) * FPS)
    func = np.zeros([total_frames, num_classes])
    bound = np.zeros([total_frames])
    lens, i = 0, 0
    while i * SR < audio.shape[-1]:
        seg = audio[i * SR:min((i + WIN) * SR, audio.shape[-1])]
        if seg.shape[0] <= 1024:
            break
        muq_long = muq(seg.unsqueeze(0), output_hidden_states=True)["hidden_states"][10]
        torch.cuda.empty_cache()
        fm_long = musicfm.get_predictions(seg.unsqueeze(0))[1][10]
        torch.cuda.empty_cache()
        muq_short, fm_short = [], []
        for j in range(i, i + WIN, 30):
            part = audio[j * SR:min((j + 30) * SR, audio.shape[-1], (i + WIN) * SR)]
            if j * SR >= audio.shape[-1] or part.shape[0] <= 1024:
                break
            muq_short.append(muq(part.unsqueeze(0), output_hidden_states=True)["hidden_states"][10])
            fm_short.append(musicfm.get_predictions(part.unsqueeze(0))[1][10])
            torch.cuda.empty_cache()
        embs = [torch.concatenate(fm_short, dim=1), torch.concatenate(muq_short, dim=1), fm_long, muq_long]
        n = min(x.shape[1] for x in embs)
        if max(x.shape[1] for x in embs) - n > 4:
            raise ValueError("embedding lengths differ too much")
        embd = torch.concatenate([x[:, :n, :] for x in embs], axis=-1)
        _, out = model.infer(input_embeddings=embd, dataset_ids=torch.tensor([5], device=device, dtype=torch.long),
                             label_id_masks=torch.tensor(mask, device=device, dtype=torch.bool).unsqueeze(0).unsqueeze(0),
                             with_logits=True)
        f0 = int(i * FPS)
        f1 = f0 + min(math.ceil(WIN * FPS), out["boundary_logits"][0].shape[0])
        func[f0:f1, :] = out["function_logits"][0].detach().float().cpu().numpy()
        bound[f0:f1] = out["boundary_logits"][0].detach().float().cpu().numpy()
        lens += f1 - f0
        i += WIN
    logits = {"function_logits": torch.from_numpy(func[:lens]).unsqueeze(0),
              "boundary_logits": torch.from_numpy(bound[:lens]).unsqueeze(0)}
    segs = postprocess_functional_structure(logits, hp)
    fl = torch.from_numpy(func[:lens][:, LABEL_IDS])
    return {"fps": FPS,
            "boundary": torch.sigmoid(torch.from_numpy(bound[:lens])).numpy().astype(np.float32),
            "func": torch.softmax(fl, dim=1).numpy().astype(np.float32),
            "seg_start": np.array([s[0] for s in segs], dtype=np.float32),
            "seg_label": np.array([str(s[1]) for s in segs])}


def main(lists):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    files = []
    for lp in lists:
        with open(lp, encoding="utf-8") as f:
            files += [line.strip() for line in f if line.strip()]
    files = list(dict.fromkeys(files))
    if AUDIO:  # the lists hold paths from the Windows PC; here the files sit flat in one folder
        files = [os.path.join(AUDIO, p.replace("\\", "/").rsplit("/", 1)[-1]) for p in files]
    os.makedirs(CACHE, exist_ok=True)
    todo = [p for p in files if not os.path.exists(os.path.join(CACHE, os.path.splitext(os.path.basename(p))[0] + ".npz"))]
    if SHARD:
        i, n = (int(x) for x in SHARD.split("/"))
        todo = todo[i::n]
    print(f"{len(files)} files, {len(todo)} to analyse", flush=True)
    if not todo:
        return
    # SongFormer's code expects to run from its own folder, with its third-party models importable
    os.chdir(SF)
    sys.path[:0] = [SF, os.path.join(SF, "..", "third_party")]
    if importlib.util.find_spec("msaf") is None:  # only used by SongFormer's evaluation code
        stub = types.ModuleType("msaf.eval")
        stub.compute_results = None
        sys.modules["msaf"] = types.ModuleType("msaf")
        sys.modules["msaf.eval"] = stub
    import numpy as np
    import torch
    device = "cuda" if torch.cuda.is_available() else "cpu"
    models = load_models(device)
    done = 0
    for k, path in enumerate(todo, 1):
        name = os.path.splitext(os.path.basename(path))[0]
        t0 = time.time()
        try:
            if device == "cuda":
                torch.cuda.reset_peak_memory_stats()
            # half precision: the full-precision run filled the 8 GB card and spilled into slow shared memory
            with torch.no_grad(), torch.autocast("cuda", dtype=torch.float16, enabled=HALF and device == "cuda"):
                res = analyse(path, models, device)
            np.savez_compressed(os.path.join(CACHE, name + ".npz"), **res)
            done += 1
            peak = torch.cuda.max_memory_allocated() / 2**30 if device == "cuda" else 0
            print(f"[{k}/{len(todo)}] {time.time() - t0:.0f}s {peak:.1f}GB  {name}", flush=True)
        except Exception as e:
            print(f"[{k}/{len(todo)}] FAILED {name}: {type(e).__name__}: {str(e)[:200]}", flush=True)
            if device == "cuda":
                torch.cuda.empty_cache()
    print(f"finished, analysed {done} new tracks", flush=True)


if __name__ == "__main__":
    import importlib.util
    main(sys.argv[1:])
