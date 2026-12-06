FROM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml editions.json ./
COPY packages ./packages
RUN bun install --frozen-lockfile

ENV NODE_ENV=production
WORKDIR /app/packages/webui
RUN bun run build
WORKDIR /app
RUN bun build packages/webui/deploy/container-main.ts --compile --outfile /out/ellmgate-webui
RUN install -d -m 0755 -o 65532 -g 65532 /rootfs/var/lib/ellmgate-webui

FROM cgr.dev/chainguard/nginx@sha256:4d55e189f7a719394e102b83d5037f95461d13b90eddb46a7a9e16653d10b4dc AS runtime
COPY --from=build /rootfs/ /
COPY --from=build /app/packages/webui/dist /usr/share/ellmgate-webui/html
COPY --from=build /out/ellmgate-webui /usr/local/bin/ellmgate-webui
COPY licence.md THIRD_PARTY_LICENSES packages/webui/THIRD_PARTY_NOTICES.txt /usr/share/doc/ellmgate-webui/
USER 65532:65532
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3     CMD ["/usr/local/bin/ellmgate-webui", "health"]

ARG ELLMGATE_VERSION
LABEL org.opencontainers.image.version="${ELLMGATE_VERSION}"

ENTRYPOINT ["/usr/local/bin/ellmgate-webui"]
