# Reads KEY=VALUE pairs from .env; real environment variables win. Two files:
# rekordbox/.env (optional, wins) and the ledroom-app root .env this folder lives in.
import os

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_vals = {}
for _path in (os.path.join(_ROOT, '.env'), os.path.join(os.path.dirname(_ROOT), '.env')):
    try:
        with open(_path, encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith('#') and '=' in line:
                    k, v = line.split('=', 1)
                    if v.strip():
                        _vals.setdefault(k.strip(), v.strip())
    except FileNotFoundError:
        pass


def env(key, default=None):
    return os.environ.get(key) or _vals.get(key) or default
