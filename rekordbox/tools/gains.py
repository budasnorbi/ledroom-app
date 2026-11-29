# Prints the live per-part ISO gains of every deck.
# 7.2.19: StretchableAudioSource keeps them in an Array<Part*> at +0xf8 (count +0x104),
# gain float at part+4 (7.2.14: array at +0xe8). 7.2.20 live test: the source
# object is NOT replaced per track (same pointer across two loads that both
# logged 'track loaded'), so do not use this pointer to detect track changes.
# The printed list is that Part array in the exe's own order, which is ONE-BASED:
# SetPartIso's target forwards PART+1 (lea edx, [rbp + 1] at 0x30d6ddb) and the
# source indexes the array by it (cmp edx, [rcx + 0x104] at 0x30df813), so
# position 0 is the entry no PART id selects (full mix) and position i holds
# PART i-1. Never read position 0 as PART 0.
import os, sys, re, struct
sys.path.insert(0, 'tools')
from mem import *
log = open(os.path.join(os.environ['LOCALAPPDATA'], 'StemMixer.log'), encoding='utf-8', errors='replace').read()
log = log[log.rfind('StemMixer loaded'):]  # the log appends across sessions: use the latest one
g = int(re.findall(r'graph ([0-9A-F]+) registered', log)[0], 16)  # first graph = the decks
data = q(g + 0x430)
for i in range(d(g + 0x43c)):
    src = q(q(q(q(data + 8 * i) + 0x50) + 0x100) + 0x2c8)  # sender -> player -> core -> source
    cnt, arr = d(src + 0x104), q(src + 0xf8)
    print('deck', i + 1, 'src', hex(src), [round(struct.unpack('<f', read(q(arr + 8 * k) + 4, 4))[0], 3) for k in range(min(cnt or 0, 8))])
