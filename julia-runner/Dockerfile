FROM julia:1.10.12-bookworm AS julia
FROM python:3.12-slim-bookworm
ARG HTTP_PROXY
ARG HTTPS_PROXY
COPY --from=julia /usr/local/julia /usr/local/julia
ENV PATH="/usr/local/julia/bin:${PATH}" JULIA_DEPOT_PATH=/opt/julia-depot JULIA_PROJECT=/opt/julia-env JULIA_NUM_THREADS=1 JULIA_NUM_PRECOMPILE_TASKS=4 OPENBLAS_NUM_THREADS=1 GKSwstype=100
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libxt6 libxrender1 libxext6 libfontconfig1 fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
COPY julia-runner/requirements.txt /runner/requirements.txt
RUN pip install --no-cache-dir -r /runner/requirements.txt
COPY julia-runner/install.jl /runner/install.jl
COPY julia-runner/Project.toml julia-runner/Manifest.toml /opt/julia-env/
RUN julia --startup-file=no /runner/install.jl
COPY julia-runner/ /runner/
RUN julia --startup-file=no /runner/precompile.jl
RUN pip install --no-cache-dir jupyter_client==8.6.3
ENV JUPYTER=/usr/local/bin/jupyter JULIA_NUM_PRECOMPILE_TASKS=2
RUN julia --startup-file=no -e 'using Pkg; Pkg.add(PackageSpec(name="IJulia", version="1.34.4")); Pkg.precompile()'
COPY notebook-kernels/service.py /runner/notebook_api.py
COPY notebook-kernels/install.py /runner/install_notebook.py
RUN python /runner/install_notebook.py julia
ENV JULIA_PKG_OFFLINE=true PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /runner
HEALTHCHECK --interval=20s --timeout=5s --start-period=10s CMD python /runner/health.py
CMD ["python", "/runner/service.py"]
