"""What plays when, measured on the Demucs stems: kick and hat hits per 16th note,
how loud each stem really is, and the song's energy. Self-check: python music_facts.py"""
import os

import librosa
import numpy as np
import scipy.signal as sg

SR = 22050
HOP = 44  # 2 ms
# (low, high) Hz of the drums stem each sound is told by
# (no snare: the kick's click fills its band, it read as a snare on every beat)
DRUMS = {"kick": (35, 150), "snare": (1500, 5000), "hat": (7000, 10500)}  # snare: its crack, under the hats
SEARCH = 0.09  # the drums may sit this far (s) off rekordbox's grid
VOICE_MS = 10  # step of the voice curve
NOTE_MS = 20  # step of the note lines


def rises(y, lo, hi, ms=10, step=5):
    """How much a band's level (over `ms`) rises in `step` frames, per 2 ms frame: a peak at each hit."""
    band = sg.sosfiltfilt(sg.butter(4, [lo, hi], "band", fs=SR, output="sos"), y)
    n = SR * ms // 1000
    level = np.sqrt(np.convolve(band ** 2, np.ones(n) / n, "same"))[::HOP]
    out = np.zeros_like(level)
    out[step:] = np.maximum(0, level[step:] - level[:-step])
    return out


def at(env, times):
    return env[np.clip((np.asarray(times) * SR / HOP).astype(int), 0, len(env) - 1)]


def grid_offset(env, beats):
    """Seconds after rekordbox's beats at which the kicks' low band rises fastest."""
    shifts = np.arange(-SEARCH, SEARCH, 0.002)
    return float(shifts[np.argmax([at(env, beats + s).mean() for s in shifts])])


def attack(y, beats, low):
    """Seconds after rekordbox's beats at which the drums' hits on them start. Before `low`, where
    the kicks' low band rises: a kick starts high and falls into it 10 to 80 ms after it is heard."""
    shifts = np.arange(max(-SEARCH, low - SEARCH), low + 0.001, 0.002)
    env = rises(y, 35, 1000)  # under the hats: loud ones a 16th before the kick were taken for it
    rise = np.array([at(env, beats + s).mean() for s in shifts])
    rise -= np.median(rise)  # hats that run all the time
    return float(shifts[np.argmax(rise >= 0.5 * rise.max())])


def drum_hits(sources, beats):
    """({name: strength 0..1 per 16th note of the beats}, grid offset in ms of the drums).
    sources: {name: (signal, low Hz, high Hz)}, "kick" among them."""
    ends = np.append(beats[1:], beats[-1] + np.median(np.diff(beats)))
    slots = np.concatenate([np.linspace(a, b, 5)[:-1] for a, b in zip(beats, ends)])
    # a held low bass note swells with each of its waves (up to 36 ms long): over 10 ms that read as a
    # hit on every slot
    envs = {k: rises(y, lo, hi, *((50, 15) if k == "bass" else ())) for k, (y, lo, hi) in sources.items()}
    near = np.arange(-0.03, 0.031, 0.002)
    low = grid_offset(envs["kick"], beats)
    kicks = at(envs["kick"], (beats + low)[:, None] + near).max(1)
    if kicks.max() > 0:
        offset = attack(sources["kick"][0], beats[kicks > 0.4 * np.percentile(kicks, 90)], low)
    else:  # no drums: the grid itself
        low = offset = 0.0
    hits = {}
    for name, env in envs.items():
        peak = at(env, (slots + (low if name == "kick" else offset))[:, None] + near).max(1)
        # against the song's own loud hits: the strongest slot of each beat, its 90th percentile
        loud = np.percentile(peak.reshape(-1, 4).max(1), 90) + 1e-9
        hits[name] = np.clip(peak / loud, 0, 1).round(2).tolist()
    return hits, round(offset * 1000)


def melody(y, beats):
    """How high the lead (the other stem) plays per beat, 0 (its lowest) to 1, None where it is
    quiet: the brightness centre of its sound, on a log scale, against the song's own range."""
    hop = 512
    y = sg.sosfiltfilt(sg.butter(4, [200, 5000], "band", fs=SR, output="sos"), y)
    cent = librosa.feature.spectral_centroid(y=y, sr=SR, hop_length=hop)[0]
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0]
    t = np.arange(cent.size) * hop / SR
    edges = np.append(beats, beats[-1] + np.median(np.diff(beats)))
    idx = np.searchsorted(edges, t, side="right") - 1
    loud = np.percentile(rms, 90)
    out = []
    for b in range(len(beats)):
        sel = (idx == b) & (rms > loud * 0.25)
        out.append(float(np.log2(np.median(cent[sel]))) if sel.sum() >= 3 else None)
    known = [v for v in out if v is not None]
    if not known:
        return [None] * len(beats)
    lo, hi = np.percentile(known, 5), np.percentile(known, 95)
    return [None if v is None else round(float(np.clip((v - lo) / (hi - lo + 1e-9), 0, 1)), 2) for v in out]


def notes(y, low, high, clear):
    """The line a stem plays: its note (MIDI number) every NOTE_MS, None where it is quiet or no
    single note stands out. The strongest note with its overtones per frame, joined into the
    smoothest path, so one stray frame does not jump an octave. `clear`: a note counts when every
    other one is weaker than this share of it (chords: no guess is better than a wrong one)."""
    hop = SR * NOTE_MS // 1000
    n = high - low + 1
    # 24 notes over the highest for the overtones, below half the sample rate
    c = np.abs(librosa.cqt(y, sr=SR, hop_length=hop, fmin=librosa.midi_to_hz(low), n_bins=n + 24))
    loud = c[:n].max(0)
    sal = sum(w * c[k:k + n] for k, w in ((0, 1), (12, 0.6), (19, 0.4), (24, 0.3)))
    # not the octave below a note either, which has all of that note's overtones as its own
    sal[:n - 12] -= 0.5 * np.maximum(0, sal[12:] - 2 * c[:n - 12])
    sal = np.clip(sal / (sal.max(0) + 1e-9), 0.01, 1)
    # a step costs more the wider it is, up to an octave
    jump = np.abs(np.arange(n)[:, None] - np.arange(n))
    move = -0.35 * (jump > 0) - 0.03 * np.minimum(jump, 12)
    score, back = np.log(sal[:, 0]), np.zeros(sal.shape, int)
    for t in range(1, sal.shape[1]):
        way = score[:, None] + move
        back[:, t] = way.argmax(0)
        score = way.max(0) + np.log(sal[:, t])
    path = np.zeros(sal.shape[1], int)
    path[-1] = score.argmax()
    for t in range(len(path) - 1, 0, -1):
        path[t - 1] = back[path[t], t]
    own = sal[path, np.arange(len(path))]
    # the strongest other note, not counting the note's own overtones: in a chord it is as strong
    apart = np.abs(np.arange(n)[:, None] - path)
    rival = np.where((apart < 2) | (apart % 12 == 0) | (apart % 12 == 7) | (apart % 12 == 5), 0, sal).max(0)
    heard = (loud > np.percentile(loud, 90) * 0.12) & (own > 0.5) & (rival < clear * own)
    return [int(low + p) if h else None for p, h in zip(path, heard)]


def voice_curve(y):
    """How strongly the voice sings, 0..1 every VOICE_MS over the whole song: up at once when it
    comes in, falling with the sound, 0 in the breaths. Syllables ripple it, they do not blink."""
    n = SR // 50  # 20 ms
    # not every 220th sample: 10 ms is 220.5, which would drift 0.1 s in 45 s
    frames = (np.arange(0, len(y) * 1000 // SR, VOICE_MS) * SR / 1000).astype(int)
    y = sg.sosfiltfilt(sg.butter(4, 150, "high", fs=SR, output="sos"), y)  # bass bleed out
    power = np.convolve(y ** 2, np.ones(n) / n, "same")[frames]
    db = 10 * np.log10(power + 1e-12)
    db -= np.percentile(db, 95)  # against the song's own loud vocals
    sings = db > -14
    edges = np.flatnonzero(np.diff(np.r_[0, sings, 0]))
    for a, b in zip(edges[::2], edges[1::2]):
        if b - a < 80 // VOICE_MS:  # a click or bleed, not a voice
            sings[a:b] = False
    level = np.where(sings, 0.5 + 0.5 * np.clip((db + 14) / 12, 0, 1), 0)
    # hold each peak 150 ms, then fall to dark in 250 ms at the fastest
    hold = 150 // VOICE_MS
    held = np.array([level[max(0, i - hold):i + 1].max() for i in range(len(level))])
    for i in range(1, len(held)):
        held[i] = max(held[i], held[i - 1] - VOICE_MS / 250)
    return held.round(2).tolist()


def sound_curve(y):
    """How loud the music bed plays, 0..1 every VOICE_MS: what quiet parts' light follows, so it
    shows what plays instead of pulsing on its own. 24 dB under the song's loud parts is dark;
    up at once with the sound, falling in 400 ms at the fastest so a pad's notes do not flicker."""
    n = SR // 50  # 20 ms
    frames = (np.arange(0, len(y) * 1000 // SR, VOICE_MS) * SR / 1000).astype(int)
    power = np.convolve(y ** 2, np.ones(n) / n, "same")[frames]
    db = 10 * np.log10(power + 1e-12)
    level = np.clip(1 + (db - np.percentile(db, 95)) / 24, 0, 1)
    hold = 100 // VOICE_MS
    held = np.array([level[max(0, i - hold):i + 1].max() for i in range(len(level))])
    for i in range(1, len(held)):
        held[i] = max(held[i], held[i - 1] - VOICE_MS / 400)
    return held.round(2).tolist()


def facts(stem_dir, beats):
    """All measurements for deep.json's `facts`."""
    y = {n: librosa.load(os.path.join(stem_dir, f"{n}.wav"), sr=SR, mono=True)[0]
         for n in ("vocals", "drums", "bass", "other")}
    power = {n: np.percentile(librosa.feature.rms(y=v, frame_length=2048, hop_length=512)[0] ** 2, 95)
             for n, v in y.items()}
    top = max(power.values())
    mix = sum(y.values())
    if power["drums"] < top * 10 ** -2.5:  # only bleed (make_show.py's limit): no grid to be told by it
        y["drums"] = np.zeros_like(y["drums"])
    # the bass's and the lead's own notes too: the riffs and stabs a show's accents follow
    hits, offset = drum_hits({**{k: (y["drums"], *band) for k, band in DRUMS.items()},
                              "bass": (y["bass"], 30, 250), "lead": (y["other"], 300, 5000)}, beats)
    centroid = librosa.feature.spectral_centroid(y=mix, sr=SR, hop_length=2048)[0]
    rms = librosa.feature.rms(y=mix, frame_length=2048, hop_length=2048)[0]
    loud = rms > np.percentile(rms, 60)
    count = {n: float(np.mean(np.array(h) > 0.4)) for n, h in hits.items()}
    return {
        "hits": hits,
        "gridOffsetMs": offset,
        "voice": {"stepMs": VOICE_MS, "level": voice_curve(y["vocals"])},
        "melody": melody(y["other"], beats),
        # the notes played and sung, for the app's "From the music" curves
        "notes": {"stepMs": NOTE_MS, "lead": notes(y["other"], 52, 88, 0.6),
                  "bass": notes(y["bass"], 21, 60, 0.85), "voice": notes(y["vocals"], 45, 81, 0.75)},
        # the music bed without drums and voice (they have their own looks): pads, synths, bass
        "sound": {"stepMs": VOICE_MS, "level": sound_curve(y["other"] + y["bass"])},
        # dB under the song's loudest stem: a stem far down is only bleed from the others
        "stemDb": {n: round(float(10 * np.log10(p / top + 1e-9)), 1) for n, p in power.items()},
        # what the library's songs are compared by
        "energy": {"tempo": round(60 / float(np.median(np.diff(beats))), 1),
                   "brightness": round(float(np.median(centroid[loud]))),
                   "drums": round(count["kick"] + count["hat"], 3),
                   "loudShare": round(float(np.mean(rms > 0.6 * np.percentile(rms, 95))), 3)},
    }


if __name__ == "__main__":
    import tempfile

    import soundfile

    # a kick on each beat 20 ms late, a noise burst (hat) between the beats
    beats = np.arange(32) * 0.5 + 0.5
    y = np.zeros(int(SR * 17))
    k = np.arange(int(0.15 * SR)) / SR
    kick = np.sin(2 * np.pi * 55 * k) * np.exp(-k * 18)
    hat = np.random.default_rng(0).normal(size=k.size) * np.exp(-k * 80) * 0.3
    for b in beats:
        for t, sound in ((b + 0.02, kick), (b + 0.27, hat)):
            i = int(t * SR)
            y[i:i + k.size] += sound
    hits, offset = drum_hits({k: (y, *band) for k, band in DRUMS.items()}, beats)
    kicks, hats = (np.array(hits[n]).reshape(-1, 4) for n in ("kick", "hat"))
    assert abs(offset - 20) <= 4, offset
    assert (kicks[:, 0] > 0.8).all() and (kicks[:, 2] < 0.3).all()
    assert (hats[:, 2] > 0.5).all() and (hats[:, 0] < 0.3).all()
    # a kick that starts high and falls into its band 50 ms later (162075258): told by its start, and
    # the hats stay between the beats. A held low bass note on each beat is one hit, not four
    kick = np.sin(2 * np.pi * np.cumsum(45 + 355 * np.exp(-k / 0.04)) / SR) * np.exp(-k * 8)
    y, bass = np.zeros((2, int(SR * 17)))
    n = np.arange(int(0.47 * SR)) / SR
    low = sum(np.sin(2 * np.pi * 41.2 * h * n) / h for h in range(1, 6)) * np.minimum(1, (0.47 - n) / 0.02)
    for b in beats:
        for sig, t, sound in ((y, b, kick), (y, b + 0.25, hat), (bass, b, low)):
            i = int(t * SR)
            sig[i:i + sound.size] += sound
    sources = {k: (y, *band) for k, band in DRUMS.items()} | {"bass": (bass, 30, 250)}
    hits, late = drum_hits(sources, beats)
    kicks, hats, held = (np.array(hits[n]).reshape(-1, 4) for n in ("kick", "hat", "bass"))
    assert abs(late) <= 4 and (kicks[:, 0] > 0.8).all() and (hats[:, 2] > 0.5).all(), (late, hats[:4])
    assert (held[:, 0] > 0.8).all() and (held[:, 1:] < 0.4).all(), held[:4]
    # no drums: the other hits are looked for on the grid itself
    hits, late = drum_hits({"kick": (0 * y, 35, 150), "bass": (bass, 30, 250)}, beats)
    assert late == 0 and np.array(hits["bass"]).reshape(-1, 4)[:, 0].min() > 0.8, late
    # a voice from 2.875 s to 4.5 s with a 100 ms gap between syllables, and a 20 ms click
    voice = np.zeros(SR * 120)
    for a, b in ((2.875, 3.5), (3.6, 4.5), (6, 6.02)):
        i, j = int(a * SR), int(b * SR)
        voice[i:j] = np.sin(2 * np.pi * 440 * np.arange(j - i) / SR)
    voice[100 * SR:] = np.sin(2 * np.pi * 440 * np.arange(20 * SR) / SR)  # no drift by then
    lit = np.flatnonzero(voice_curve(voice)) * VOICE_MS / 1000
    late = lit[lit > 50]
    lit = lit[lit < 50]
    assert abs(late[0] - 100) <= 0.02, late[0]
    assert abs(lit[0] - 2.875) <= 0.02 and 4.5 < lit[-1] < 5, (lit[0], lit[-1])
    assert (np.diff(lit) < 0.015).all()  # no blink between the syllables
    # a loud pad 1-3 s, a 12 dB quieter one 4-6 s, silence between
    pad = np.zeros(SR * 8)
    for a, b, amp in ((1, 3, 1.0), (4, 6, 0.25)):
        pad[a * SR:b * SR] = amp * np.sin(2 * np.pi * 220 * np.arange((b - a) * SR) / SR)
    snd = np.array(sound_curve(pad))
    at_s = lambda s: snd[int(s * 1000 / VOICE_MS)]
    assert at_s(2) > 0.95 and 0.4 < at_s(5) < 0.6, (at_s(2), at_s(5))
    assert at_s(1.03) > 0.9 and at_s(3.2) > 0.3 and at_s(3.8) == 0, (at_s(1.03), at_s(3.2), at_s(3.8))
    assert (np.abs(np.diff(snd[int(1.2 * 100):int(2.8 * 100)])) < 0.01).all()  # a held pad holds still
    # a lead climbing an octave per 2 s, silent from 8 s
    t = np.arange(SR * 10) / SR
    lead = np.where(t < 8, np.sin(2 * np.pi * 400 * np.cumsum(2 ** (t / 2)) / SR), 0)
    mel = melody(lead, np.arange(0, 10, 0.5))
    assert mel[2] < mel[8] < mel[14], mel  # rising
    assert mel[17] is None and mel[19] is None, mel  # silent
    # a lead of four notes over quiet chords is followed; loud chords alone give no line
    def tone(note, s):
        t = np.arange(int(s * SR)) / SR
        return sum(np.sin(2 * np.pi * librosa.midi_to_hz(note) * h * t) / h for h in range(1, 6))
    tune = [72, 76, 74, 79] * 4
    riff = np.concatenate([tone(n, 0.5) for n in tune])
    chord = sum(tone(n, 8) for n in (60, 64, 67))
    line = notes(riff + 0.15 * chord, 52, 88, 0.6)
    assert [line[int((i * 0.5 + 0.25) * 1000 / NOTE_MS)] for i in range(len(tune))] == tune
    assert np.mean([n is not None for n in notes(chord, 52, 88, 0.6)]) < 0.3
    # a song without drums, only bleed 70 ms off the beat: nothing to tell the grid by. Its bass goes
    # below E1, as club basses do: not read an octave up
    sub = [24, 27, 36, 31] * 8
    played = np.concatenate([tone(n, 0.5) for n in sub])
    thud = tone(40, 0.5) * np.exp(-9 * np.arange(SR // 2) / SR)
    bleed = 0.003 * np.r_[np.zeros(int(0.07 * SR)), np.tile(thud, 32)][:played.size]
    song = {"drums": bleed, "bass": played, "other": np.resize(riff, played.size), "vocals": 0 * played}
    with tempfile.TemporaryDirectory() as folder:
        for name, sig in song.items():
            soundfile.write(os.path.join(folder, f"{name}.wav"), sig, SR, subtype="FLOAT")
        got = facts(folder, np.arange(32) * 0.5)
    line = got["notes"]["bass"]
    assert got["gridOffsetMs"] == 0 and got["energy"]["drums"] == 0, got["gridOffsetMs"]
    assert [line[int((i * 0.5 + 0.25) * 1000 / NOTE_MS)] for i in range(len(sub))] == sub, line
    print("selfcheck ok, offset", offset)
