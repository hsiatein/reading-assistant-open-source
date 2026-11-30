FROM rust:1.98.1-bookworm
ARG HTTP_PROXY
ARG HTTPS_PROXY
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv lldb-14 libfontconfig1-dev fonts-dejavu-core pkg-config && rm -rf /var/lib/apt/lists/*
RUN rustup component add rust-analyzer rust-src rustfmt
RUN python3 -m venv /opt/controller
ENV PATH="/opt/controller/bin:${PATH}" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY rust-runner/requirements.txt /runner/requirements.txt
RUN pip install --no-cache-dir -r /runner/requirements.txt
COPY rust-runner/Cargo.* /opt/rust-libs/
COPY rust-runner/prepare.py /runner/prepare.py
RUN python /runner/prepare.py
COPY rust-runner/ /runner/
RUN pip install --no-cache-dir jupyter_client==8.6.3
RUN cargo install --locked evcxr_jupyter --version 0.22.0 && evcxr_jupyter --install && mkdir -p /usr/local/share/jupyter/kernels && cp -r /root/.local/share/jupyter/kernels/rust /usr/local/share/jupyter/kernels/
COPY notebook-kernels/service.py /runner/notebook_api.py
COPY notebook-kernels/install.py /runner/install_notebook.py
RUN python /runner/install_notebook.py rust
ENV CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=2
WORKDIR /runner
HEALTHCHECK --interval=20s --timeout=5s --start-period=10s CMD python /runner/health.py
CMD ["python", "/runner/service.py"]
