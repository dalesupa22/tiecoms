FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    libreoffice-writer libreoffice-calc python3-uno fonts-liberation2 fonts-crosextra-carlito \
    fonts-crosextra-caladea fonts-dejavu-core tini && rm -rf /var/lib/apt/lists/* \
    && mkdir /run/office && chown 100:101 /run/office
COPY server.py /opt/server.py
USER 100:101
ENTRYPOINT ["/usr/bin/tini", "--", "python3", "-B", "/opt/server.py"]
