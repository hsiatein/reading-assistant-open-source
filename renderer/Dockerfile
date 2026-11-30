FROM ghcr.io/typst/typst:0.15.1 AS typst
FROM python:3.12-slim
ARG HTTP_PROXY
ARG HTTPS_PROXY
RUN apt-get -o Acquire::Retries=3 update && apt-get -o Acquire::Retries=3 install -y --no-install-recommends chromium ffmpeg fonts-noto-cjk fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir fastapi==0.135.1 uvicorn==0.42.0 playwright==1.62.0 Pillow==12.1.1
COPY --from=typst /bin/typst /usr/local/bin/typst
COPY renderer/install_tinymist.py renderer/tinymist-LICENSE.txt /renderer/
RUN python /renderer/install_tinymist.py && tinymist --version
COPY renderer/ /renderer/
COPY app/vendor/visual/ /renderer/vendor/
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD python /renderer/health.py
CMD ["python","/renderer/service.py"]
