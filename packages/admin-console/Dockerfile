FROM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml editions.json ./
COPY packages ./packages
RUN bun install --frozen-lockfile
ENV NODE_ENV=production
RUN cd packages/admin-console && bun run sync:branding && bun run build
RUN mkdir -p /prod && cp package.json bun.lock bunfig.toml /prod/ \
 && for manifest in packages/*/package.json packages/desktop/ui/package.json packages/sdk/js/package.json; do \
      mkdir -p "/prod/$(dirname "$manifest")" && cp "$manifest" "/prod/$manifest"; \
    done \
 && cd /prod \
 && bun install --production --frozen-lockfile --linker hoisted --ignore-scripts --filter @vindcom/admin-console
RUN install -d -m 0755 -o 1001 -g 1001 /rootfs/app /rootfs/app/certs

FROM cgr.dev/chainguard/glibc-dynamic@sha256:b5a44dcc898ff8303843118ace1c0ff7be53b260915e3fae8a38112528de4c22 AS runtime
COPY --from=build /rootfs/ /
COPY --from=build /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=1001:1001 /app/packages/admin-console/build ./build
COPY --from=build --chown=1001:1001 /app/packages/admin-console/package.json ./package.json
COPY --from=build --chown=1001:1001 /app/packages/admin-console/scripts ./scripts
COPY --from=build --chown=1001:1001 /app/packages/admin-console/branding ./branding
COPY --from=build --chown=1001:1001 /app/packages/admin-console/branding ./branding-default
COPY --from=build --chown=1001:1001 /app/packages/admin-console/migrations ./migrations
COPY --from=build --chown=1001:1001 /app/packages/web-categories/pack ./web-categories/pack
COPY --from=build --chown=1001:1001 /app/packages/web-categories/safety-net.txt ./web-categories/safety-net.txt
COPY --from=build --chown=1001:1001 /app/packages/admin-console/assets ./assets
COPY --from=build --chown=1001:1001 /app/packages/admin-console/server.js ./server.js
COPY --from=build --chown=1001:1001 /prod/node_modules ./node_modules
COPY --from=build --chown=1001:1001 /app/packages/admin-console-core/package.json ./packages/admin-console-core/package.json
COPY --from=build --chown=1001:1001 /app/packages/admin-console-core/src ./packages/admin-console-core/src
COPY --from=build --chown=1001:1001 /app/packages/platform-core/package.json ./packages/platform-core/package.json
COPY --from=build --chown=1001:1001 /app/packages/platform-core/src ./packages/platform-core/src
COPY licence.md THIRD_PARTY_LICENSES packages/admin-console/THIRD_PARTY_NOTICES.txt /usr/share/doc/ellmgate-admin-console/

USER 1001:1001

EXPOSE 3000
ARG ELLMGATE_VERSION
LABEL org.opencontainers.image.version="${ELLMGATE_VERSION}"
ENV ADMIN_CONSOLE_VERSION=${ELLMGATE_VERSION}
CMD ["bun", "run", "server.js"]
