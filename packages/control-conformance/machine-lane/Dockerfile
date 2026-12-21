FROM debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates socat \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd --system --gid 1001 ellmgate \
    && useradd --system --uid 1001 --gid 1001 --no-create-home --home-dir /home/ellmgate --shell /usr/sbin/nologin ellmgate

ARG ELLMGATE_VERSION
LABEL org.opencontainers.image.version="${ELLMGATE_VERSION}"
