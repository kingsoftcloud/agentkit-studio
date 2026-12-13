ARG MOBILE_EDGE_IMAGE=caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
FROM ${MOBILE_EDGE_IMAGE}

COPY dist/mobile-remote/ /srv/mobile/
COPY deploy/studio-relay/mobile.Caddyfile /etc/caddy/Caddyfile

EXPOSE 8080
