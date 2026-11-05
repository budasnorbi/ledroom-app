# Measures loopback RMS (dBFS) of the default speaker for N seconds.
import sys, numpy as np, soundcard as sc, warnings
warnings.filterwarnings('ignore')
sec = float(sys.argv[1]) if len(sys.argv) > 1 else 2
dev = sys.argv[2] if len(sys.argv) > 2 else sc.default_speaker().name
mic = sc.get_microphone(dev, include_loopback=True)
with mic.recorder(samplerate=48000) as r:
    d = r.record(numframes=int(48000*sec))
rms = np.sqrt(np.mean(d**2)) + 1e-12
print(f"{20*np.log10(rms):.1f} dBFS")
