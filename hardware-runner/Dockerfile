FROM ubuntu:24.04 AS circuit
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip openjdk-17-jdk-headless && rm -rf /var/lib/apt/lists/*
ARG CIRCUITJS_COMMIT=5bdb1296ce6a82f79515f4f1dd1b9a86e03236f7
RUN curl -fL --retry 3 --max-time 240 https://github.com/pfalstad/circuitjs1/archive/${CIRCUITJS_COMMIT}.tar.gz -o /tmp/source.tgz && mkdir /src && tar -xzf /tmp/source.tgz -C /src --strip-components=1 \
 && curl -fL --retry 3 https://github.com/gwtproject/gwt/releases/download/2.12.2/gwt-2.12.2.zip -o /tmp/gwt.zip && unzip -q /tmp/gwt.zip -d /opt
RUN mkdir /out /classes && cp -r /src/war/. /out/ \
 && javac -cp '/opt/gwt-2.12.2/*' -sourcepath /src/src -d /classes /src/src/com/lushprojects/circuitjs1/rebind/*.java \
 && java -Xmx2g -cp '/classes:/opt/gwt-2.12.2/*:/src/src' com.google.gwt.dev.Compiler -localWorkers 2 -war /out com.lushprojects.circuitjs1.circuitjs1 \
 && cp /src/COPYING.txt /out/COPYING.txt && printf '%s\n' "https://github.com/pfalstad/circuitjs1/tree/${CIRCUITJS_COMMIT}" > /out/SOURCE.txt \
 && rm -rf /out/WEB-INF /out/shortrelay.php

FROM ubuntu:24.04
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl gnupg python3 python3-venv gcc g++ make verilator gcc-riscv64-unknown-elf gdb-multiarch libicu74 libunwind8 libfontconfig1 libfreetype6 libgtk-3-0t64 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://build.openmodelica.org/apt/openmodelica.asc | gpg --dearmor -o /usr/share/keyrings/openmodelica.gpg \
 && printf '%s\n' 'deb [signed-by=/usr/share/keyrings/openmodelica.gpg] https://build.openmodelica.org/apt noble stable' > /etc/apt/sources.list.d/openmodelica.list \
 && apt-get -o Acquire::https::Timeout=60 -o Acquire::http::Timeout=60 -o Acquire::Retries=3 update && apt-get -o Acquire::https::Timeout=60 -o Acquire::Retries=3 install -y --no-install-recommends omc && rm -rf /var/lib/apt/lists/*
RUN curl -fL --retry 3 --max-time 240 https://github.com/modelica/ModelicaStandardLibrary/archive/refs/tags/v4.0.0.tar.gz -o /tmp/msl.tgz \
 && mkdir /tmp/msl /opt/modelica && tar -xzf /tmp/msl.tgz -C /tmp/msl --strip-components=1 \
 && cp -a /tmp/msl/Modelica '/opt/modelica/Modelica 4.0.0' \
 && cp -a /tmp/msl/ModelicaServices '/opt/modelica/ModelicaServices 4.0.0' \
 && cp /tmp/msl/Complex.mo '/opt/modelica/Complex 4.0.0.mo' && rm -rf /tmp/msl /tmp/msl.tgz
ARG RENODE_VERSION=1.17.0
RUN curl -fL --retry 3 https://github.com/renode/renode/releases/download/v${RENODE_VERSION}/renode-${RENODE_VERSION}.linux-portable.tar.gz -o /tmp/renode.tgz \
 && mkdir /opt/renode && tar -xzf /tmp/renode.tgz -C /opt/renode --strip-components=1 && rm /tmp/renode.tgz
RUN python3 -m venv /opt/api && /opt/api/bin/pip install --no-cache-dir fastapi==0.135.1 uvicorn==0.42.0 pygdbmi==0.11.0
RUN mkdir /opt/renode/svd \
 && curl -fL --retry 3 --max-time 120 https://dl.antmicro.com/projects/renode/svd/FE310.svd.gz -o /opt/renode/svd/FE310.svd.gz \
 && sed -i 's|https://dl.antmicro.com/projects/renode/svd/FE310.svd.gz|/opt/renode/svd/FE310.svd.gz|' /opt/renode/platforms/cpus/sifive-fe310.repl
COPY --from=circuit /out /opt/circuitjs
COPY hardware-runner/ /runner/
RUN OPENMODELICALIBRARY=/opt/modelica omc /runner/install.mos && chmod -R a+rX /opt/modelica \
 && /opt/api/bin/python /runner/versions.py && /opt/api/bin/python /runner/prepare_web.py
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 DOTNET_EnableDiagnostics=0
WORKDIR /runner
HEALTHCHECK --interval=20s --timeout=5s --start-period=15s --retries=3 CMD /opt/api/bin/python /runner/health.py
CMD ["/opt/api/bin/python", "/runner/service.py"]
