#!/usr/bin/env bash
set -euo pipefail
umask 077

release=agentkit-mobile-remote
portal=agentkit-remote.agent.kspmas.ksyun.com
secret="$release-tls"
challenge_dir=/var/run/caddy/acme
config=${AGENTKIT_MOBILE_CERT_KUBECONFIG:?Set the production kubeconfig for the mobile release}
kube() { kubectl --kubeconfig "$config" -n agentengine "$@"; }

mode=${1:-issue}
ingress=$(kube get ingress "$release" -o json)
hosts=$(jq -er --arg release "$release" --arg portal "$portal" '
  [.spec.rules[] | select(any(.http.paths[]; .path == "/" and .backend.service.name == $release)) | .host]
  | if index($portal) == null or any(.[]; test("^[a-z0-9-]+\\.agent\\.kspmas\\.ksyun\\.com$") | not)
    then error("Expected the dedicated production mobile hostnames") else .[] end
' <<< "$ingress")

if [[ "$mode" == publish-challenge || "$mode" == remove-challenge ]]; then
  host=${CERTBOT_IDENTIFIER:-${CERTBOT_DOMAIN:-}}
  token=${CERTBOT_TOKEN:-}
  [[ "$token" =~ ^[A-Za-z0-9_-]+$ && $'\n'"$hosts"$'\n' == *$'\n'"$host"$'\n'* ]]
  path="$challenge_dir/$token"
  if [[ "$mode" == remove-challenge ]]; then
    kube exec "deployment/$release" -c site -- rm -f "$path"
    exit
  fi
  printf '%s' "${CERTBOT_VALIDATION:?}" | kube exec -i "deployment/$release" -c site -- sh -ec '
    mkdir -p "$1"
    umask 022
    cat > "$2"
  ' _ "$challenge_dir" "$path"
  served=$(curl --fail --silent --show-error --location --proto-redir '=https' --noproxy '*' --max-time 12 \
    "http://$host/.well-known/acme-challenge/$token")
  [[ "$served" == "$CERTBOT_VALIDATION" ]]
  exit
fi

active_secret=$(jq -er --arg portal "$portal" '.spec.tls[] | select(.hosts | index($portal)) | .secretName' <<< "$ingress")
state=${AGENTKIT_MOBILE_CERT_STATE_DIR:-"$HOME/.local/state/agentkit-mobile-production-acme"}
script="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
printf -v hook '%q' "$script"
domains=()
while IFS= read -r host; do domains+=(-d "$host"); done <<< "$hosts"
case "$mode" in
  issue)  options=(--keep-until-expiring) ;;
  dry-run) options=(--dry-run) ;;
  renew-now)
    [[ "$active_secret" == "$secret" ]] || { echo 'Activate the dedicated TLS Secret on the mobile ingress before testing renewal.' >&2; exit 1; }
    options=(--force-renewal)
    ;;
  verify) options=() ;;
  *) echo 'Use issue, dry-run, renew-now, or verify' >&2; exit 2 ;;
esac

if [[ "$mode" != verify ]]; then
  mkdir -p "$state"
  uvx --from certbot==5.10.0 certbot certonly --config-dir "$state/config" --work-dir "$state/work" --logs-dir "$state/logs" \
    --cert-name "$release" --non-interactive --agree-tos --register-unsafely-without-email \
    --manual --preferred-challenges http --manual-auth-hook "bash $hook publish-challenge" \
    --manual-cleanup-hook "bash $hook remove-challenge" "${options[@]}" "${domains[@]}"
  [[ "$mode" != dry-run ]] || exit 0
fi

fingerprint() { openssl x509 -noout -fingerprint -sha256; }
certificate_dates() {
  LC_ALL=C openssl x509 -noout -startdate -enddate \
    | LC_ALL=C jq -nceR '[inputs | split("=")[1] | strptime("%b %d %H:%M:%S %Y GMT") | mktime] | select(length == 2)'
}
verify() {
  local expected="$1" host served
  while IFS= read -r host; do
    served=$(openssl s_client -connect "$host:443" -servername "$host" -verify_hostname "$host" \
      -verify_return_error </dev/null 2>/dev/null | fingerprint) || return 1
    [[ "$served" == "$expected" ]] || return 1
  done <<< "$hosts"
  printf '%s\n' "$expected"
}
if [[ "$mode" == verify ]]; then
  [[ "$active_secret" == "$secret" ]]
  expected=$(kube get secret "$secret" -o go-template='{{index .data "tls.crt" | base64decode}}' | fingerprint)
  verify "$expected"
  exit
fi

lineage="$state/config/live/$release"
publish_dir=$(mktemp -d "$state/publish.XXXXXX")
trap 'rm -rf "$publish_dir"' EXIT
chain="$publish_dir/fullchain.pem"
key="$publish_dir/privkey.pem"
cp "$lineage/fullchain.pem" "$chain"
cp "$lineage/privkey.pem" "$key"
while IFS= read -r host; do openssl x509 -in "$chain" -noout -checkhost "$host" >/dev/null; done <<< "$hosts"
[[ "$(openssl x509 -in "$chain" -noout -pubkey)" == "$(openssl pkey -in "$key" -pubout)" ]]
expected=$(fingerprint < "$chain")
dates=$(certificate_dates < "$chain")
if ! jq -ne --argjson dates "$dates" '$dates[0] <= now and $dates[1] > now' >/dev/null; then
  echo 'The local certificate is outside its validity period.' >&2
  exit 1
fi

current_ingress=$(kube get ingress "$release" -o json | jq -Sc '.spec | {rules,tls}')
if [[ "$current_ingress" != "$(jq -Sc '.spec | {rules,tls}' <<< "$ingress")" ]]; then
  echo 'The mobile ingress changed during issuance. Recheck its hostnames before retrying.' >&2
  exit 1
fi

backup="$publish_dir/previous.json"
candidate="$publish_dir/candidate.json"
installed="$publish_dir/installed.json"
kube get secret "$secret" --ignore-not-found -o json > "$backup"
if [[ -s "$backup" ]]; then
  previous_chain="$publish_dir/previous.pem"
  jq -er '.data["tls.crt"]' "$backup" | openssl base64 -d -A > "$previous_chain"
  previous=$(fingerprint < "$previous_chain")
  if [[ "$previous" == "$expected" ]]; then
    if [[ "$mode" == renew-now ]]; then
      echo 'Forced renewal returned the same certificate.' >&2
      exit 1
    fi
    if [[ "$active_secret" == "$secret" ]]; then
      verify "$expected"
    else
      printf 'Dedicated TLS Secret ready: %s\n%s\n' "$secret" "$expected"
    fi
    exit
  fi
  previous_dates=$(certificate_dates < "$previous_chain")
  if ! jq -ne --argjson current "$dates" --argjson installed "$previous_dates" '$current > $installed' >/dev/null; then
    echo 'The dedicated TLS Secret already contains a newer certificate or a different certificate with the same dates.' >&2
    exit 1
  fi
elif [[ "$mode" == renew-now ]]; then
  echo 'The active TLS Secret is missing. Use issue to create it.' >&2
  exit 1
fi

patch_tls() {
  local version="$1" material="$2" patch="$publish_dir/patch.json"
  jq -n --slurpfile version "$version" --slurpfile material "$material" '
    $version[0].metadata as $metadata | $material[0].data as $tls
    | [{op:"test", path:"/metadata/uid", value:$metadata.uid},
       {op:"test", path:"/metadata/resourceVersion", value:$metadata.resourceVersion},
       {op:"replace", path:"/data/tls.crt", value:$tls["tls.crt"]},
       {op:"replace", path:"/data/tls.key", value:$tls["tls.key"]}]
  ' > "$patch" &&
    kube patch secret "$secret" --type=json --patch-file "$patch" -o json 2>"$publish_dir/patch-error.log"
}

kube create secret tls "$secret" --cert="$chain" --key="$key" --dry-run=client -o json > "$candidate"
if [[ -s "$backup" ]]; then
  if ! patch_tls "$backup" "$candidate" > "$installed"; then
    echo 'TLS publication was rejected. Recheck the dedicated Secret before retrying.' >&2
    exit 1
  fi
elif ! kube create -f "$candidate" -o json > "$installed" 2>"$publish_dir/create-error.log"; then
  echo 'TLS Secret creation was rejected. Recheck the dedicated Secret before retrying.' >&2
  exit 1
fi
if [[ "$active_secret" != "$secret" ]]; then
  printf 'Dedicated TLS Secret ready: %s\n%s\n' "$secret" "$expected"
  exit
fi
for attempt in {1..20}; do
  if verify "$expected"; then exit; fi
  sleep 1
done
if [[ -s "$backup" ]]; then
  if patch_tls "$installed" "$backup" >/dev/null; then
    echo 'Restored the previous TLS certificate.' >&2
  else
    echo 'The cluster rejected automatic rollback. Recheck the live TLS Secret before writing it.' >&2
  fi
fi
echo 'Ingress did not serve the issued certificate for all mobile origins.' >&2
exit 1
