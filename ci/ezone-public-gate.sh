#!/usr/bin/env bash
set -euo pipefail

# Validate the checkout before restoring tools, fetching inputs, or installing
# dependencies: those operations can execute code from this working tree.
expected="${SYS_BUILD_COMMIT:?Ezone must supply the immutable build commit}"
[[ "$expected" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid build commit' >&2; exit 2; }
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
actual="$(git -C "$repo_root" rev-parse HEAD)"
[[ "$actual" == "$expected" ]] || { echo "Wrong checkout: expected $expected, got $actual" >&2; exit 2; }
printf 'Verified Ezone bootstrap checkout: %s\n' "$actual"
cd "$repo_root"

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print $NF}'
  else
    echo 'A SHA-256 tool is required' >&2
    exit 2
  fi
}

# Restore pinned tools without adding binaries or their cache history to the
# product branch. The SHA-256 checks remain mandatory before execution.
restore_worker_archive() {
  local archive="$1" object="$2" expected="$3" temporary
  [[ -f "$archive" ]] && return 0
  git cat-file -e "$object^{blob}" 2>/dev/null || return 0
  mkdir -p "$(dirname "$archive")"
  temporary="$(mktemp "${archive}.XXXXXXXX")"
  if ! git cat-file blob "$object" > "$temporary" || [[ "$(sha256_file "$temporary")" != "$expected" ]]; then
    rm -f "$temporary"
    echo 'Pinned worker archive checksum mismatch' >&2
    exit 1
  fi
  mv "$temporary" "$archive"
}

# The private cache is preferred, but a newly pinned Node archive may not have
# reached every worker yet. Download only the exact musl archive and apply
# the same mandatory checksum before using it. A network failure still permits
# the package-manager fallback below.
download_worker_archive() {
  local archive="$1" url="$2" expected="$3" temporary
  [[ -f "$archive" ]] && return 0
  command -v curl >/dev/null 2>&1 || return 0
  mkdir -p "$(dirname "$archive")"
  temporary="$(mktemp "${archive}.XXXXXXXX")"
  if ! curl --fail --location --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 90 --output "$temporary" "$url"; then
    rm -f "$temporary"
    return 0
  fi
  if [[ "$(sha256_file "$temporary")" != "$expected" ]]; then
    rm -f "$temporary"
    echo 'Downloaded worker archive checksum mismatch' >&2
    exit 1
  fi
  mv "$temporary" "$archive"
}

# The Alpine worker uses a musl Node build. A glibc archive cannot run with
# the pinned musl runtime, even after changing the ELF interpreter.
node_archive="$repo_root/.ci-tools/node-v24.22.3/node-linux-x64-musl.tar.xz"
node_object=e7f35c0145d210a99d065a9a2d758e88c1872af2
node_sha256=f44568163cd3671fe8273f47f10a9e8b3117c5a2c7add40d53d01a89c13e6095
node_libs_archive="$repo_root/.ci-tools/node-runtime-libraries.tar.gz"
node_libs_object=ee8d9651d24c80aad9a90407b9142c1e695dbbef
node_libs_sha256=127c4a3eab99ab5c48bea474f12d08c80c3590a63892d130e1c02f272b13cb02
pnpm_archive="$repo_root/.ci-tools/pnpm-v10.33.2/pnpm.tgz"

# DSH 0.2.3 runtime range: 24.22.3+ on Node 24, 26.13.1+ on later majors.
node_version_ok() {
  local major minor patch
  [[ "${1#v}" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || return 1
  major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]} patch=${BASH_REMATCH[3]}
  case "$major" in
    24) (( minor > 22 || (minor == 22 && patch >= 3) )) ;;
    26) (( minor > 13 || (minor == 13 && patch >= 1) )) ;;
    *) (( major > 26 )) ;;
  esac
}

node_ok=false
if command -v node >/dev/null 2>&1 && node_version_ok "$(node --version 2>/dev/null || true)"; then node_ok=true; fi

# Fetch a dedicated active CI input when a clean/single-branch clone lacks the
# blobs. Development branch cleanup must not remove the worker's bootstrap tools.
cache_objects=(e40c700f23af7f7043735845d554d79757e750eb e75c9202b3e056860860953b0540ec8efaefe99a)
if [[ "$node_ok" != true ]]; then cache_objects+=("$node_object" "$node_libs_object"); fi
for object in "${cache_objects[@]}"; do
  if ! git -C "$repo_root" cat-file -e "$object^{blob}" 2>/dev/null; then
    git -C "$repo_root" fetch --no-tags origin refs/heads/codex/studio-ci-tool-cache-v1
    break
  fi
done
restore_worker_archive "$repo_root/.ci-tools/gitleaks-v8.30.1/gitleaks.tar.gz" e40c700f23af7f7043735845d554d79757e750eb 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
restore_worker_archive "$pnpm_archive" e75c9202b3e056860860953b0540ec8efaefe99a 7a7bcf13d7f6ceb3946c03978373d99be9fde1cafc3000bdfed4c4f791167610

# Configure the Ezone CI job to run this file for merge requests and master.
# The Ezone workers do not have reliable access to GitHub release assets. Use
# the pinned scanner from the worker image, GITLEAKS_BIN, or the worker-provided
# Linux archive; GitHub Actions may still download it through
# ci/install-gitleaks.sh. The Alpine worker also needs the pinned Node and
# pnpm versions for the repository gate, so bootstrap those archives before
# falling back to its configured package mirror.
# RUN_REF_PARITY=1 is used only for the post-merge parity job, never as a
# reason to bypass the source and package gates.
if [[ -z "${GITLEAKS_BIN:-}" ]]; then
  GITLEAKS_BIN="$(command -v gitleaks 2>/dev/null || true)"
  if [[ -z "$GITLEAKS_BIN" ]]; then
    archive="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.ci-tools/gitleaks-v8.30.1/gitleaks.tar.gz"
    scanner_dir="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/agentkit-gitleaks"
    if [[ -f "$archive" ]]; then
      if command -v sha256sum >/dev/null 2>&1; then
        archive_sha="$(sha256sum "$archive" | awk '{print $1}')"
      elif command -v shasum >/dev/null 2>&1; then
        archive_sha="$(shasum -a 256 "$archive" | awk '{print $1}')"
      elif command -v openssl >/dev/null 2>&1; then
        archive_sha="$(openssl dgst -sha256 "$archive" | awk '{print $NF}')"
      else
        echo 'A SHA-256 tool is required to verify the worker-provided Gitleaks archive' >&2
        exit 2
      fi
      [[ "$archive_sha" == '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb' ]] || {
        echo 'Worker-provided Gitleaks archive checksum mismatch' >&2
        exit 1
      }
      mkdir -p "$scanner_dir"
      tar -xzf "$archive" -C "$scanner_dir" gitleaks
      chmod 700 "$scanner_dir/gitleaks"
      GITLEAKS_BIN="$scanner_dir/gitleaks"
    fi
  fi
  if [[ -z "$GITLEAKS_BIN" ]]; then
    echo 'Ezone CI requires Gitleaks 8.30.1 in the worker image, GITLEAKS_BIN, or the worker-provided scanner archive' >&2
    exit 2
  fi
  export GITLEAKS_BIN
fi
tool_dir="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/agentkit-tools"
if [[ "$node_ok" != true ]]; then
  restore_worker_archive "$node_archive" "$node_object" "$node_sha256"
  restore_worker_archive "$node_libs_archive" "$node_libs_object" "$node_libs_sha256"
  download_worker_archive "$node_archive" \
    'https://unofficial-builds.nodejs.org/download/release/v24.22.3/node-v24.22.3-linux-x64-musl.tar.xz' "$node_sha256"
  if [[ -f "$node_archive" && -f "$node_libs_archive" ]]; then
    [[ "$(sha256_file "$node_archive")" == "$node_sha256" ]] || {
      echo 'Worker-provided Node.js archive checksum mismatch' >&2
      exit 1
    }
    [[ "$(sha256_file "$node_libs_archive")" == "$node_libs_sha256" ]] || {
      echo 'Worker-provided Node.js runtime libraries checksum mismatch' >&2
      exit 1
    }
    mkdir -p "$tool_dir/node" "$tool_dir/node-libs" "$tool_dir/bin"
    tar -xJf "$node_archive" -C "$tool_dir/node" --strip-components=1
    tar -xzf "$node_libs_archive" -C "$tool_dir/node-libs"
    if ! command -v patchelf >/dev/null 2>&1; then
      if command -v apk >/dev/null 2>&1; then
        apk add --no-cache patchelf
      else
        echo 'Ezone CI requires patchelf to run the pinned Node.js binary on Alpine 3.11' >&2
        exit 2
      fi
    fi
    patchelf --set-interpreter "$tool_dir/node-libs/ld-musl-x86_64.so.1" --set-rpath "$tool_dir/node-libs" "$tool_dir/node/bin/node"
    cat > "$tool_dir/bin/node" <<EOF
#!/usr/bin/env sh
exec "$tool_dir/node/bin/node" "\$@"
EOF
    chmod 700 "$tool_dir/bin/node"
    export PATH="$tool_dir/bin:$PATH"
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache nodejs-current npm
  else
    echo 'Ezone CI requires Node.js 24.22.3+ (or 26.13.1+) and this worker has no bootstrap archive or apk' >&2
    exit 2
  fi
fi
if ! node_version_ok "$(node --version)"; then
  echo "Ezone CI requires Node.js 24.22.3+ (or 26.13.1+); found $(node --version). Update the worker image or the pinned tool cache." >&2
  exit 2
fi
pnpm_ok=false
if command -v pnpm >/dev/null 2>&1 && [[ "$(pnpm --version 2>/dev/null || true)" == '10.33.2' ]]; then pnpm_ok=true; fi
if [[ "$pnpm_ok" != true ]]; then
  if [[ -f "$pnpm_archive" ]]; then
    pnpm_sha="$(sha256_file "$pnpm_archive")"
    [[ "$pnpm_sha" == '7a7bcf13d7f6ceb3946c03978373d99be9fde1cafc3000bdfed4c4f791167610' ]] || {
      echo 'Worker-provided pnpm archive checksum mismatch' >&2
      exit 1
    }
    mkdir -p "$tool_dir/pnpm" "$tool_dir/bin"
    tar -xzf "$pnpm_archive" -C "$tool_dir/pnpm" --strip-components=1
    cat > "$tool_dir/bin/pnpm" <<EOF
#!/usr/bin/env sh
    exec node "$tool_dir/pnpm/bin/pnpm.cjs" "\$@"
EOF
    chmod 700 "$tool_dir/bin/pnpm"
    export PATH="$tool_dir/bin:$PATH"
  elif command -v npm >/dev/null 2>&1; then
    npm install --global --no-audit --no-fund pnpm@10.33.2
  else
    echo 'Ezone CI requires pnpm 10.33.2 and no bootstrap archive or npm is available' >&2
    exit 2
  fi
fi
store_dir="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/agentkit-pnpm-store"
for attempt in 1 2; do
  # A stalled registry transfer must leave time for the actual test gate.
  # The next attempt reuses only packages admitted into the pnpm store.
  registry='https://registry.npmjs.org'
  # The regional mirror is only a transfer fallback. The frozen lockfile still
  # verifies every archive; neither package versions nor integrity checks change.
  if [[ "$attempt" == 2 ]]; then registry='https://registry.npmmirror.com'; fi
  if npm_config_network_concurrency=8 npm_config_fetch_retries=1 npm_config_fetch_timeout=60000 \
      node ci/run-with-deadline.mjs --timeout-ms 210000 --kill-grace-ms 15000 -- \
      pnpm install --frozen-lockfile --prefer-offline --reporter=append-only --store-dir "$store_dir" --registry="$registry"; then
    break
  else
    status=$?
    if [[ "$attempt" == 2 ]] || [[ "$status" != 124 ]]; then
      exit "$status"
    fi
    echo 'Ezone dependency install timed out; retrying with the same frozen lockfile and store.' >&2
  fi
done
bash ci/ezone-native-gate.sh

if [[ "${RUN_REF_PARITY:-0}" == "1" ]]; then
  make ref-parity
fi
