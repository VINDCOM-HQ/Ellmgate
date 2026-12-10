FROM rust:1.93-slim-bookworm@sha256:5b9332190bb3b9ece73b810cd1f1e9f06343b294ce184bcb067f0747d7d333ea AS build
WORKDIR /build

RUN apt-get update && apt-get install -y --no-install-recommends \
        pkg-config \
        ca-certificates \
        perl \
        make \
        cmake \
        clang \
    && rm -rf /var/lib/apt/lists/*

COPY packages/gateway/Cargo.toml packages/gateway/Cargo.lock ./packages/gateway/
COPY packages/gateway/crates/core/Cargo.toml ./packages/gateway/crates/core/
COPY packages/gateway/crates/process-limits/Cargo.toml ./packages/gateway/crates/process-limits/
COPY packages/platform-log-rs/Cargo.toml ./packages/platform-log-rs/
COPY packages/web-category-pack/Cargo.toml ./packages/web-category-pack/
COPY packages/product-version-rs ./packages/product-version-rs
COPY packages/process-self-rs ./packages/process-self-rs
COPY packages/engine-api-rs ./packages/engine-api-rs
COPY packages/gateway-api-rs ./packages/gateway-api-rs
COPY packages/sse-rs ./packages/sse-rs
COPY packages/declarative-rs ./packages/declarative-rs
COPY packages/engine-config-rs ./packages/engine-config-rs
COPY release/version.json ./release/version.json
COPY packages/platform-core/src/schemas/policy-capabilities.json packages/platform-core/src/schemas/policy-readonly-allowlist.json packages/platform-core/src/schemas/policy-refusal-classes.json packages/platform-core/src/schemas/policy-tool-defaults.json ./packages/platform-core/src/schemas/
ARG ELLMGATE_VERSION
RUN mkdir -p packages/gateway/src packages/gateway/crates/core/src packages/gateway/crates/process-limits/src packages/platform-log-rs/src packages/web-category-pack/src \
    && echo 'fn main() {}' > packages/gateway/src/main.rs \
    && echo '' > packages/gateway/src/lib.rs \
    && echo '' > packages/gateway/crates/core/src/lib.rs \
    && echo '' > packages/gateway/crates/process-limits/src/lib.rs \
    && echo '' > packages/platform-log-rs/src/lib.rs \
    && echo '' > packages/web-category-pack/src/lib.rs \
    && cargo build --release --locked --manifest-path packages/gateway/Cargo.toml --bin ellmgate-gateway \
    && rm -rf packages/gateway/src packages/gateway/crates/core/src packages/gateway/crates/process-limits/src packages/platform-log-rs/src packages/web-category-pack/src

COPY packages/gateway/src ./packages/gateway/src
COPY packages/gateway/crates ./packages/gateway/crates
COPY packages/platform-log-rs/src ./packages/platform-log-rs/src
COPY packages/web-category-pack/src ./packages/web-category-pack/src
COPY packages/web-categories/safety-net.txt ./packages/web-categories/safety-net.txt
COPY packages/web-categories/pack/categories.pack packages/web-categories/pack/manifest.json ./packages/web-categories/pack/
COPY packages/gateway/migrations ./packages/gateway/migrations
COPY packages/gateway/assets ./packages/gateway/assets
RUN touch packages/gateway/src/main.rs packages/gateway/src/lib.rs packages/gateway/crates/core/src/lib.rs packages/gateway/crates/process-limits/src/lib.rs packages/platform-log-rs/src/lib.rs packages/web-category-pack/src/lib.rs \
    && cargo build --release --locked --manifest-path packages/gateway/Cargo.toml --bin ellmgate-gateway

RUN install -d -m 0755 -o 1001 -g 1001 /rootfs/app /rootfs/app/logs

FROM cgr.dev/chainguard/glibc-dynamic@sha256:3359c6ba6b3bcf3b1d2179849f782365564cb262789e732e2833b25b9a8c00f1 AS runtime

COPY --from=build /rootfs/ /
COPY --from=build /build/packages/gateway/target/release/ellmgate-gateway /usr/local/bin/ellmgate-gateway
COPY licence.md THIRD_PARTY_LICENSES packages/gateway/THIRD_PARTY_NOTICES.txt /usr/share/doc/ellmgate-gateway/

WORKDIR /app
USER 1001:1001

ENV GATEWAY_BIND_ADDR=0.0.0.0:8787     GATEWAY_LOG_DIR=/app/logs

EXPOSE 8787

HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=20s     CMD ["/usr/local/bin/ellmgate-gateway", "health"]

ARG ELLMGATE_VERSION
LABEL org.opencontainers.image.version="${ELLMGATE_VERSION}"

ENTRYPOINT ["/usr/local/bin/ellmgate-gateway"]
