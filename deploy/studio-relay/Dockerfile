ARG NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
FROM ${NODE_IMAGE}
WORKDIR /srv/studio-relay
COPY --chmod=0644 deploy/studio-relay/package.json deploy/studio-relay/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chmod=0644 src/studio-relay/*.mjs ./src/studio-relay/
USER 1000:1000
EXPOSE 8787 8788
CMD ["node", "src/studio-relay/cli.mjs", "serve"]
