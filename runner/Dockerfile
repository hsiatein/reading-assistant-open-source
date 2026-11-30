FROM python:3.12-slim
ARG HTTPS_PROXY
ARG HTTP_PROXY
WORKDIR /runner
COPY runner/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY runner/ /runner/
RUN pip install --no-cache-dir jupyter_client==8.6.3 ipykernel==6.30.1 matplotlib==3.10.6
COPY notebook-kernels/service.py /runner/notebook_api.py
COPY notebook-kernels/install.py /runner/install_notebook.py
RUN python /runner/install_notebook.py python
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD python /runner/health.py
CMD ["python", "/runner/service.py"]
