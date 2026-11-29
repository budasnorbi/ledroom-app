# Copies the Node package (node/) plus the deck-state header it compiles against
# into another project's vendored copy, e.g. ledroom-app's packages/rekordbox-reader:
#   py tools/vendor_node.py D:\Code\ledroom-app\packages\rekordbox-reader
# The destination keeps its own package.json except "version", "description",
# "types" and "dependencies", which follow node/package.json (its build scripts and
# devDependencies stay). Rebuild there afterwards (pnpm install / npm run build).
import json, os, shutil, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FILES = ['index.js', 'index.d.ts', 'rekordbox-reader.cpp', 'binding.gyp', 'test.js']
SYNCED_KEYS = ['version', 'description', 'types', 'dependencies']


def main():
    if len(sys.argv) != 2:
        sys.exit('usage: vendor_node.py <destination package folder>')
    dest = sys.argv[1]
    if not os.path.isfile(os.path.join(dest, 'package.json')):
        sys.exit('%s has no package.json' % dest)
    for f in FILES:
        shutil.copyfile(os.path.join(ROOT, 'node', f), os.path.join(dest, f))
    # binding.gyp adds ../src for deckstate.h; a header next to the .cpp is found first
    shutil.copyfile(os.path.join(ROOT, 'src', 'deckstate.h'), os.path.join(dest, 'deckstate.h'))
    ours = json.load(open(os.path.join(ROOT, 'node', 'package.json'), encoding='utf-8'))
    p = os.path.join(dest, 'package.json')
    theirs = json.load(open(p, encoding='utf-8'))
    for k in SYNCED_KEYS:
        if k in ours:
            theirs[k] = ours[k]
    with open(p, 'w', encoding='utf-8', newline='\n') as fh:
        json.dump(theirs, fh, indent=2)
        fh.write('\n')
    print('copied %s + deckstate.h, synced %s into %s' % (', '.join(FILES), ', '.join(SYNCED_KEYS), dest))


if __name__ == '__main__':
    main()
