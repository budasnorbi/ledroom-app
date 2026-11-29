# Where the per-build offset tables live and which exe belongs to each.
#   src/offsets/rb_<version>.h, e.g. rb_7_2_20.h for rekordbox 7.2.20
#   exe: .env RB_EXE_<version with _> (RB_EXE_7_2_20); the newest table falls
#   back to RB_EXE / REKORDBOX_DIR like every other tool.
import os, re  # not glob: tools/glob.py shadows it
from dotenv_lite import env

DIR = os.path.join('src', 'offsets')


def versions():
    """Table versions present, oldest first ('7.2.19', '7.2.20')."""
    vs = [re.match(r'rb_(\d+(?:_\d+)*)\.h$', os.path.basename(p)) for p in os.listdir(DIR)]
    vs = [m.group(1).replace('_', '.') for m in vs if m]
    return sorted(vs, key=lambda v: tuple(int(x) for x in v.split('.')))


def newest():
    return versions()[-1]


def path(version=None):
    return os.path.join(DIR, 'rb_%s.h' % (version or newest()).replace('.', '_'))


def source(version=None):
    return open(path(version), encoding='utf-8').read()


def exe(version=None):
    version = version or newest()
    e = env('RB_EXE_' + version.replace('.', '_'))
    if not e and version == newest():
        e = env('RB_EXE') or os.path.join(env('REKORDBOX_DIR') or '.', 'rekordbox.exe')
    return e


def absent(src):
    """Names set to kAbsent (not ported for that build)."""
    return set(re.findall(r'\b(k\w+)\s*=\s*kAbsent\b', re.sub(r'//[^\n]*', '', src)))


def touches_tables(files):
    return any(f == 'src/offsets.h' or f.startswith('src/offsets/') for f in files)
