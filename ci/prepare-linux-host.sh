#!/usr/bin/env bash
# Used by the PR and desktop acceptance jobs on disposable GitHub-hosted Ubuntu runners.
set -euo pipefail
# Both dependencies are supplied by Ubuntu. Other runner repositories cannot
# provide this dependency and need not be reachable for this job.
ubuntu_sources=(-o Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources -o Dir::Etc::sourceparts=-)
sudo apt-get "${ubuntu_sources[@]}" update -o Acquire::Retries=5 \
  -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20
sudo apt-get "${ubuntu_sources[@]}" install -y --no-install-recommends musl-tools bubblewrap
# Ubuntu 24.04 restricts user namespaces. Grant only the packaged sandbox
# executable on this disposable runner, keeping the global policy intact.
if [[ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]] &&
   [[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)" == 1 ]]; then
  sudo apparmor_parser --replace <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>
/usr/bin/bwrap flags=(unconfined) {
  userns,
}
PROFILE
fi
# Match the pinned Host's read-only probe before starting the full build.
bwrap --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent -- true
