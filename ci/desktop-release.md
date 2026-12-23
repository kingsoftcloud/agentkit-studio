# Studio desktop release gates

PRs, merge groups and main pushes run three isolated `public-checks` jobs. Each runs the public audits, patch checks and packaging checks, with its own runner, dedicated UID and serial test process. Only the sorted test files are split round-robin. The required `public-gate` job accepts only success of the entire matrix. The desktop workflow applies the same partition to the selected commit. It resolves product inputs once, from that commit, after all source checks pass. Local `make public-gate` runs the full suite by default.

## Stable candidate recovery

- Sign and verify both platforms. Keep notarization, client rebuild comparison and first launch on the macOS builder. The Windows qualification job checks the macOS baseline ZIP, staged feed, range support and ZIP digest alongside the native Windows differential upgrade, restart and retained data. It no longer launches a separate macOS updater. Use the same signed main checkout for `pnpm publish-desktop-stable`, its `--dry-run` rehearsal and `--qualification-run ID` recovery.
- Both original ZIPs download in parallel. Only the ZIP bytes persist in `.artifacts/stable-archives/<version>/`, keyed by artifact ID and digest. Each invocation checks GitHub run evidence, expiration, length and SHA-256 again, extracts fresh copies and checks the packages. Losing this directory only costs another download. Use `--no-cache` to bypass it. Delete the version directory after publication to reclaim space.
- Staging transfers up to two versioned objects at a time. Both qualification feeds wait for all five payloads. On a failed pair, let outstanding transfers finish and investigate before resuming. The existing KS3 reconciliation rejects different bytes at the same versioned key.
- For an infrastructure failure during qualification, rerun the failed jobs in the same workflow run. Resume with its ID only once the run succeeds. Each platform must have valid evidence. Promotion rechecks both sets of staged bytes, the live feeds and main. The live feeds and website aliases still update in sequence.

## Trusted release caches and publication

Only stable builds of the selected main revision reuse standalone signatures. DSH checks signing policy, file digest and actual signatures on reuse. New files still require fresh signatures. Save only digest records and distributable binaries after signer cleanup. Keep Host build and lifecycle checks on every release, even with warm dependency and browser caches.

When publishing through the studio-signing environment, dispatch publish-stable.yml on the exact main revision. Use stage-only with the successful signing run IDs, run qualify-stable-candidate.yml for the same revision and versions, then use promote with the qualification run ID. The default dry-run makes no writes. The publisher revalidates main checks and original artifacts on every invocation. If the runner cannot access storage, use the same release script on an authorized maintenance machine.
