#!/usr/bin/env bash
set -euo pipefail

# RLIMIT_NPROC is per UID on Linux. A shared Actions user cannot represent an
# isolated execution owner: concurrent Node workers consume each other's quota.
# Keep Native's limits intact and run the release gate with a dedicated owner.
workspace="${GITHUB_WORKSPACE:?GitHub workspace is required}"
scanner="${GITLEAKS_BIN:?Verified Gitleaks path is required}"
shard="${1:-}"
case "$shard" in
  ''|1/3|2/3|3/3) ;;
  *) echo 'Invalid Studio CI shard' >&2; exit 1 ;;
esac
original_uid="$(id -u)"
original_gid="$(id -g)"
gate_user=agentkit-ci
private_root="$(mktemp -d)"
traversal_paths=()
traversal_modes=()
cleanup() {
  sudo chown -R "$original_uid:$original_gid" "$workspace"
  for index in "${!traversal_paths[@]}"; do
    sudo chmod "${traversal_modes[$index]}" "${traversal_paths[$index]}"
  done
  sudo rm -rf "$private_root"
}
trap cleanup EXIT
sudo useradd --system --create-home --user-group "$gate_user"
sudo chown "$gate_user:$gate_user" "$private_root"
sudo chmod 700 "$private_root"
sudo install -m 700 -o "$gate_user" -g "$gate_user" "$scanner" "$private_root/gitleaks"
sudo install -d -m 700 -o "$gate_user" -g "$gate_user" "$private_root/tmp"
sudo install -d -m 700 -o "$gate_user" -g "$gate_user" "$private_root/config" "$private_root/cache"
browser="$(node --input-type=module -e 'import { chromium } from "playwright-core"; console.log(chromium.executablePath())')"
sudo chown -R "$gate_user:$gate_user" "$workspace"
# Hosted runners may restrict traversal of the runner home and work parents.
# Owning the checkout alone does not make its files reachable by the gate UID.
# Grant traversal only (no directory listing), then restore each original mode.
parent="$(dirname "$workspace")"
while [[ "$parent" != / ]]; do
  if ! sudo -u "$gate_user" test -x "$parent"; then
    traversal_paths+=("$parent")
    traversal_modes+=("$(stat -c '%a' "$parent")")
    sudo chmod o+x "$parent"
  fi
  parent="$(dirname "$parent")"
done
sudo -u "$gate_user" test -x "$browser"
sudo -H -u "$gate_user" env PATH="$PATH" TMPDIR="$private_root/tmp" \
  XDG_CONFIG_HOME="$private_root/config" XDG_CACHE_HOME="$private_root/cache" \
  PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:?Installed browser directory is required}" \
  AGENTKIT_NATIVE_TEST_CHROMIUM="$browser" KSADK_BROWSER_EXECUTABLE_PATH="$browser" \
  GITLEAKS_BIN="$private_root/gitleaks" AGENTKIT_CI_TEST_SHARD="$shard" AGENTKIT_TEST_CONCURRENCY=1 make public-gate
