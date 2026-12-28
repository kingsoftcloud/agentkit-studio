# Studio desktop release gates

PRs, merge groups and main pushes run three isolated `public-checks` jobs. Each runs the public audits, patch checks and packaging checks, with its own runner, dedicated UID and serial test process. Only the sorted test files are split round-robin. The required `public-gate` job accepts only success of the entire matrix. The desktop workflow applies the same partition to the selected commit. It resolves product inputs once, from that commit, after all source checks pass. Local `make public-gate` runs the full suite by default.

## Release channel

Desktop release jobs and local publishers default to `develop`. Pin one commit and version for both platforms, select `develop`, and queue Windows from the desktop workflow. Keep runner publication and GitHub Release creation off. Check both signed builds, installed clients and previous development versions before uploading from the maintainer machine. Follow the [development release commands](../docs-site/content/docs/releases/desktop-update-channels.en.mdx#publish-development-separately). Compare the development feeds with the signed artifacts and verify both stable feeds and website downloads are unchanged. Stop on any mismatch.

Reserve `stable` for a release explicitly requested for the stable channel. Specify it again for each write, including staging and recovery. A successful test, main merge or earlier release does not select a channel. The default for users installing Studio from the website remains stable.

## Stable candidate recovery

- Sign and verify both platforms. Keep notarization, client rebuild comparison and first launch on the macOS builder. The Windows qualification job checks the macOS baseline ZIP, staged feed, range support and ZIP digest alongside the native Windows differential upgrade, restart and retained data. It no longer launches a separate macOS updater. Use the same signed main checkout for `pnpm publish-desktop-stable`, its `--dry-run` rehearsal and `--qualification-run ID` recovery.
- Both original ZIPs download in parallel. Only the ZIP bytes persist in `.artifacts/stable-archives/<version>/`, keyed by artifact ID and digest. Each invocation checks GitHub run evidence, expiration, length and SHA-256 again, extracts fresh copies and checks the packages. Losing this directory only costs another download. Use `--no-cache` to bypass it. Delete the version directory after publication to reclaim space.
- Staging transfers up to two versioned objects at a time. Both qualification feeds wait for all five payloads. On a failed pair, let outstanding transfers finish and investigate before resuming. The existing KS3 reconciliation rejects different bytes at the same versioned key.
- For an infrastructure failure during qualification, rerun the failed jobs in the same workflow run. Resume with its ID only once the run succeeds. Each platform must have valid evidence. Promotion rechecks both sets of staged bytes, the live feeds and main. The live feeds and website aliases still update in sequence.

## Trusted release caches and publication

Only stable builds of the selected main revision reuse standalone signatures. DSH checks signing policy, file digest and actual signatures on reuse. New files still require fresh signatures. Save only digest records and distributable binaries after signer cleanup. Keep Host build and lifecycle checks on every release, even with warm dependency and browser caches.

Run stable publication on the maintainer machine from the signed main checkout. GitHub Actions builds, signs and qualifies the release. The local publisher handles KS3 uploads, compatibility feeds and website downloads. The optional `publish-stable.yml` workflow only runs a dry-run and receives no KS3 credentials.

```sh
pnpm publish-desktop-stable --channel stable --mac-run "$MAC_RUN" --win-run "$WIN_RUN" \
  --studio-ref "$SHA" --version "$VERSION" --expected-previous-version "$PREVIOUS"
```

Use a local GitHub CLI login with Actions access. The publisher uses a complete release credential pair from the environment when supplied. Otherwise it reads the local Studio Host global configuration, including legacy settings. It rejects partial pairs, never reads project settings and derives the bucket from the pinned production origin. The same pair covers `studio/`, `dsh-desk/feeds/` and `studio/latest/`. Keep credentials out of command arguments and release records.

The explicit stable command stages the signed files, dispatches `qualify-stable-candidate.yml`, waits for success and verifies the evidence before switching the feeds. Use `--dry-run` for read-only checks without KS3 credentials or `--stage-only` to upload and verify the seven candidate files before separate qualification. Resume with the same arguments plus `--qualification-run "$QA_RUN"` after successful qualification. Each invocation revalidates main checks and original artifacts.

Only one local publication may run at a time. After a forced termination, confirm the previous process has stopped before removing the empty `studio-stable-publication.lock` directory under the OS temporary directory. Check the live feeds and resume with the original signed runs and qualification ID if a feed has already advanced.
