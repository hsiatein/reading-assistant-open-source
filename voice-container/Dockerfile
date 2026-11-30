FROM reading-voice:rocm10-gpu
COPY requirements.txt constraints.txt /voice-container/
RUN python -m pip install --no-cache-dir -c /voice-container/constraints.txt -r /voice-container/requirements.txt \
    && python -m pip freeze > /voice-container/requirements.freeze.txt
RUN python -m pip install --no-cache-dir 'onnx==1.19.1' \
    && python -m pip freeze > /voice-container/requirements.freeze.txt
COPY bridge/ /voice/
COPY entrypoint.py probe_gpu.py engine.py fast_inference.py semantic_graph.py semantic_kernels.py conditioning.py g2pw_dedup.py GPT-SOVITS-LICENSE.txt /voice-container/
RUN mkdir -p /state /cache /home/voice && chown -R 1000:1000 /state /cache /home/voice
ENV HOME=/state XDG_CACHE_HOME=/state/cache XDG_CONFIG_HOME=/state/config \
    NLTK_DATA=/gpt-sovits/nltk_data:/gpt-sovits/runtime/nltk_data \
    PYTHONPATH=/gpt-sovits:/gpt-sovits/GPT_SoVITS:/gpt-sovits/GPT_SoVITS/BigVGAN:/gpt-sovits/tools \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    OMP_NUM_THREADS=4 OPENBLAS_NUM_THREADS=4 \
    TORCHINDUCTOR_CACHE_DIR=/state/torchinductor TRITON_CACHE_DIR=/state/triton
USER 1000:1000
WORKDIR /gpt-sovits
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=600s --retries=3 CMD python -c "import json,urllib.request; assert json.load(urllib.request.urlopen('http://127.0.0.1:8080/status',timeout=3))['ready']"
ENTRYPOINT ["python","-u","/voice-container/entrypoint.py"]
