import re, sys
data = open(sys.argv[1], 'rb').read()
out = open(sys.argv[2], 'w', encoding='utf-8')
for m in re.finditer(rb'[\x20-\x7e]{5,}', data):
    out.write(f"A {m.start():x} {m.group().decode()}\n")
for m in re.finditer(rb'(?:[\x20-\x7e]\x00){5,}', data):
    out.write(f"W {m.start():x} {m.group().decode('utf-16le')}\n")
