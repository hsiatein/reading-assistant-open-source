FROM python:3.12-slim
ARG HTTP_PROXY
ARG HTTPS_PROXY
RUN apt-get update && apt-get install -y --no-install-recommends chromium ffmpeg fonts-noto-cjk fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir fastapi==0.135.1 uvicorn==0.42.0 playwright==1.62.0
COPY renderer/ /renderer/
COPY app/vendor/visual/ /renderer/vendor/
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD python /renderer/health.py
CMD ["python","/renderer/service.py"]
