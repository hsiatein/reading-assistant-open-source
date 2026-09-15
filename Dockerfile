FROM node:22-bookworm-slim AS codex
ARG CODEX_VERSION=0.144.1
RUN npm install --global @openai/codex@${CODEX_VERSION}

FROM python:3.12-slim
WORKDIR /app
COPY --from=codex /usr/local/bin/node /usr/local/bin/node
COPY --from=codex /usr/local/lib/node_modules/@openai /usr/local/lib/node_modules/@openai
RUN ln -s /usr/local/lib/node_modules/@openai/codex/bin/codex.js /usr/local/bin/codex
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app/ app/
COPY tools/container_entry.py /app/container_entry.py
COPY config/codex.example.toml /app/codex.example.toml
RUN useradd --uid 1000 --create-home reader && mkdir /workspace /data && chown reader /workspace /data
USER 1000:1000
ENV ASSIST_DATA=/data CODEX_HOME=/data/codex CODEX_WORKSPACE=/workspace PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz',timeout=3)"
EXPOSE 8000
ENTRYPOINT ["python", "/app/container_entry.py"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
