FROM python:3.12-slim
ARG HTTPS_PROXY
ARG HTTP_PROXY
WORKDIR /runner
COPY runner/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY runner/ /runner/
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD python /runner/health.py
CMD ["python", "/runner/service.py"]
