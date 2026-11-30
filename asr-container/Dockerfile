ARG ASR_BASE_IMAGE=reading-asr-gpu:local
FROM ${ASR_BASE_IMAGE}
USER root
COPY requirements.txt constraints.txt /asr/
RUN python -m pip install --no-cache-dir -c /asr/constraints.txt -r /asr/requirements.txt \
    && python -m pip freeze > /asr/requirements.freeze.txt \
    && ffmpeg -version > /asr/ffmpeg-version.txt \
    && mkdir -p /state && chown -R 1000:1000 /state
COPY server.py fast_decode.py asr_kernels.py audio_decode.py audio_attention.py TRANSFORMERS-LICENSE.txt /asr/
ENV HOME=/state XDG_CACHE_HOME=/state/cache HF_HOME=/state/huggingface \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 \
    HF_HUB_DISABLE_PROGRESS_BARS=1 PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=2 ASR_MODEL_DIR=/model \
    TORCHINDUCTOR_CACHE_DIR=/state/torchinductor TRITON_CACHE_DIR=/state/triton \
    TORCHINDUCTOR_COMPILE_THREADS=2 ASR_FAST_DECODE=1
USER 1000:1000
WORKDIR /asr
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=300s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz',timeout=3)"
ENTRYPOINT []
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1", "--no-access-log", "--limit-concurrency", "8"]
