# The song analysis (deep_analyse.py) with the package versions of the PC's .venv-showgen
FROM pytorch/pytorch:2.5.1-cuda12.1-cudnn9-runtime
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg git build-essential && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir "cython>=3" numpy==2.4.2 scipy==1.17.0 "setuptools<81" wheel
RUN pip install --no-cache-dir allin1==1.1.0 demucs==4.1.0 librosa==0.11.0 soundfile==0.13.1 numba==0.64.0 numpy==2.4.2
# from git: the released madmom does not run on this Python
RUN pip install --no-cache-dir --no-build-isolation "git+https://github.com/CPJKU/madmom@27f032e8947204902c675e5e341a3faf5dc86dae"
# fails here, not hours later
WORKDIR /check
COPY natten_shim.py .
RUN python -c "import natten_shim; natten_shim.install(); import allin1, demucs.separate, librosa, madmom"
CMD ["python", "-u", "/data/worker.py"]
