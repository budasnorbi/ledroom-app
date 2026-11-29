# Reads KEY=VALUE pairs from the repo's .env; real environment variables win.
import os

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_vals = {}
try:
    with open(os.path.join(_ROOT, '.env'), encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                k, v = line.split('=', 1)
                _vals[k.strip()] = v.strip()
except FileNotFoundError:
    pass


def env(key, default=None):
    return os.environ.get(key) or _vals.get(key) or default
