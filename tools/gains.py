# Prints the live per-part gains of every deck (StretchableAudioSource: parts at +0xe8, count +0xf4, gain at part+4).
import os, sys, re, struct
sys.path.insert(0, 'tools')
from mem import *
log = open(os.path.join(os.environ['LOCALAPPDATA'], 'StemMixer.log')).read()
g = int(re.findall(r'graph ([0-9A-F]+) registered', log)[0], 16)
data = q(g + 0x430)
for i in range(d(g + 0x43c)):
    src = q(q(q(q(data + 8 * i) + 0x50) + 0x100) + 0x2c8)  # sender -> player -> core -> source
    cnt, arr = d(src + 0xf4), q(src + 0xe8)
    print('deck', i + 1, 'src', hex(src), [round(struct.unpack('<f', read(q(arr + 8 * k) + 4, 4))[0], 3) for k in range(min(cnt or 0, 8))])
