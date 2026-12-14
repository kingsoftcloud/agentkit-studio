#!/usr/bin/env bash
set -euo pipefail
umask 077

edge=deployment/agentkit-studio-relay-dev-public
kube() { kubectl -n agentkit-dev "$@"; }

mode=${1:-certify}
if [[ "$mode" == certify ]]; then
  STUDIO_RELAY_PUBLIC_IP=$(kube get service agentkit-studio-relay-dev-public -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
  export STUDIO_RELAY_PUBLIC_IP
fi
ip=${STUDIO_RELAY_PUBLIC_IP:?No DEV Relay public IP}
if ! [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
  echo 'Expected the DEV Relay IPv4 address' >&2
  exit 1
fi

case "$mode" in
  publish-challenge|remove-challenge)
    [[ "${CERTBOT_IDENTIFIER:-}" == "$ip" && "${CERTBOT_TOKEN:-}" =~ ^[A-Za-z0-9_-]+$ ]]
    challenge="/data/acme-challenges/$CERTBOT_TOKEN"
    if [[ "$mode" == remove-challenge ]]; then
      kube exec "$edge" -- rm -f "$challenge"
      exit
    fi
    printf '%s' "${CERTBOT_VALIDATION:?}" | kube exec -i "$edge" -- sh -ec '
      mkdir -p /data/acme-challenges
      umask 022
      cat > "$1"
    ' _ "$challenge"
    served=$(curl --fail --silent --show-error --noproxy '*' --max-time 10 \
      "http://$ip/.well-known/acme-challenge/$CERTBOT_TOKEN")
    [[ "$served" == "$CERTBOT_VALIDATION" ]]
    ;;
  certify)
    state=${STUDIO_RELAY_ACME_STATE_DIR:-"$HOME/.local/state/studio-relay-dev-acme"}
    mkdir -p "$state"
    script="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
    cert_name="studio-relay-dev-$ip"
    uvx --from certbot==5.10.0 certbot certonly \
      --config-dir "$state/config" --work-dir "$state/work" --logs-dir "$state/logs" \
      --cert-name "$cert_name" --non-interactive --agree-tos --register-unsafely-without-email \
      --keep-until-expiring --required-profile shortlived --ip-address "$ip" \
      --manual --preferred-challenges http \
      --manual-auth-hook "bash \"$script\" publish-challenge" \
      --manual-cleanup-hook "bash \"$script\" remove-challenge"

    lineage="$state/config/live/$cert_name"
    openssl x509 -in "$lineage/fullchain.pem" -noout -checkip "$ip"
    certificate_key=$(openssl x509 -in "$lineage/fullchain.pem" -noout -pubkey)
    private_key_public=$(openssl pkey -in "$lineage/privkey.pem" -pubout)
    [[ "$certificate_key" == "$private_key_public" ]]
    fingerprint=$(openssl x509 -in "$lineage/fullchain.pem" -noout -sha256 -fingerprint)
    current=$(kube exec "$edge" -- sha256sum /data/tls/current/fullchain.pem 2>/dev/null | cut -d ' ' -f 1 || true)
    candidate=$(shasum -a 256 "$lineage/fullchain.pem" | cut -d ' ' -f 1)
    previous=
    if [[ "$candidate" != "$current" ]]; then
      previous=$(kube exec "$edge" -- readlink /data/tls/current 2>/dev/null || true)
      tar -C "$lineage" -chf - fullchain.pem privkey.pem | kube exec -i "$edge" -- sh -ec '
        umask 077
        mkdir -p /data/tls
        next=$(mktemp -d /data/tls/cert.XXXXXXXX)
        tar -xf - -C "$next"
        chmod 600 "$next/fullchain.pem" "$next/privkey.pem"
        printf "%s\n" "import /etc/caddy/https.caddy" > "$next/site.caddy"
        ln -s "${next##*/}" "$next.link"
        mv -Tf "$next.link" /data/tls/current
      '
    fi
    verify() {
      local health served
      health=$(curl --fail --silent --noproxy '*' --max-time 5 "https://$ip/_studio-relay/healthz") || return 1
      served=$(openssl s_client -connect "$ip:443" </dev/null 2>/dev/null | openssl x509 -noout -sha256 -fingerprint 2>/dev/null) || return 1
      [[ "$served" == "$fingerprint" ]] || return 1
      printf '%s\n' "$health"
    }
    if verify; then exit; fi
    kube exec "$edge" -- kill -USR1 1
    for attempt in {1..10}; do
      if verify; then
        if [[ "$previous" =~ ^cert\.[A-Za-z0-9]+$ ]]; then
          directory="/data/tls/$previous"
          kube exec "$edge" -- rm -f "$directory/fullchain.pem" "$directory/privkey.pem" "$directory/site.caddy"
          kube exec "$edge" -- rmdir "$directory"
        fi
        exit
      fi
      sleep 1
    done
    echo 'The issued certificate is not yet served on the DEV Relay public address' >&2
    exit 1
    ;;
  *)
    echo "Unknown mode: $mode" >&2
    exit 1
    ;;
esac
