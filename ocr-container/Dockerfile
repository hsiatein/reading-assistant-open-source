ARG OCR_BASE_IMAGE=reading-ocr-gpu:local
FROM ${OCR_BASE_IMAGE}
COPY requirements.txt /ocr/requirements.txt
RUN python -m pip install --no-cache-dir -r /ocr/requirements.txt \
    && python -m pip freeze > /ocr/requirements.freeze.txt
COPY server.py /ocr/server.py
COPY fast_decode.py fast_vision.py fast_preprocess.py fast_prefill.py ocr_kernels.py /ocr/
RUN mkdir -p /state && chown -R 1000:1000 /state
ENV HOME=/state HF_HOME=/state/huggingface HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    OMP_NUM_THREADS=4 OPENBLAS_NUM_THREADS=4 OCR_MODEL_DIR=/model \
    TORCHINDUCTOR_CACHE_DIR=/state/torchinductor TRITON_CACHE_DIR=/state/triton
USER 1000:1000
WORKDIR /ocr
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=600s --retries=3 CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz',timeout=3)"
CMD ["uvicorn","server:app","--host","0.0.0.0","--port","8080","--no-access-log"]
