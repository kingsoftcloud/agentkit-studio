SHELL := /bin/bash
.DEFAULT_GOAL := check
.PHONY: docs-site-dev docs-site-build docs-site-check docs-site-preview

# AgentKit Studio only ships the plugin. DSH_ROOT points at the official
# DeepSeek Harness checkout and is never vendored into this repository.
# From agentengine/agentkit-studio this resolves to the sibling official DSH
# checkout under agent-sdk. Override it when the checkout lives elsewhere.
DSH_ROOT ?= $(abspath ../../deepseek-harness)
DSH_PROFILE ?= agentkit-studio
DSH_HOST ?= 127.0.0.1
DSH_WEB_PORT ?= 3098
# Only the install step may need the Host's pnpm for an existing Profile.
DSH_SOURCE_CLI := node --import tsx/esm apps/cli/src/bin.ts
PACK_DIR ?= .artifacts
DSH_PIN_VERSION := $(shell node -p "require('./dsh-pin.json').version")
DSH_PIN_COMMIT := $(shell node -p "require('./dsh-pin.json').commit")
DSH_PIN_REF := $(shell node -p "require('./dsh-pin.json').ref")
DSH_PIN_PATCH_DIRECTORY := $(shell node -p "require('./dsh-pin.json').patchDirectory")
DSH_VERSION ?= $(DSH_PIN_VERSION)
DSH_COMMIT ?= $(DSH_PIN_COMMIT)
DSH_REPO ?= https://github.com/deepseek-ai/deepseek-harness.git
DSH_REF ?= $(DSH_PIN_REF)
PATCH_ROOT ?= $(abspath $(DSH_PIN_PATCH_DIRECTORY))
STUDIO_DESKTOP_INPUT = $(abspath $(PACK_DIR)/desktop-plugin-input/$(PLUGIN_VERSION))
DESKTOP_PLUGIN_INPUTS ?= $(STUDIO_DESKTOP_INPUT)
DESKTOP_PRODUCT_NAME := $(shell node scripts/product-config.mjs name)
DESKTOP_PLUGIN_ROOTS ?= $(shell node scripts/product-config.mjs roots)
DESKTOP_PLUGIN_BUNDLES ?= $(shell node scripts/product-config.mjs bundles)
DESKTOP_PRODUCT_ICON ?= $(shell node scripts/product-config.mjs icon)
DESKTOP_PRODUCT_TRAY_ICON ?= $(shell node scripts/product-config.mjs tray)
DESKTOP_PACKAGE = node scripts/package-desktop.mjs --source "$(DSH_ROOT)" --output "$(PACK_DIR)" --patches "$(PATCH_ROOT)" --commit "$(DSH_COMMIT)" --studio-version "$(PLUGIN_VERSION)" --dsh-version "$(DSH_VERSION)"
DESKTOP_ENV = DSH_CLIENT_TITLE='$(DESKTOP_PRODUCT_NAME)' DSH_DESKTOP_PRODUCT_ICON="$(DESKTOP_PRODUCT_ICON)" DSH_DESKTOP_PRODUCT_TRAY_ICON="$(DESKTOP_PRODUCT_TRAY_ICON)" DSH_DESKTOP_PLUGIN_INPUTS="$(DESKTOP_PLUGIN_INPUTS)" DSH_DESKTOP_PLUGIN_ROOTS="$(DESKTOP_PLUGIN_ROOTS)" DSH_DESKTOP_PLUGIN_BUNDLES="$(DESKTOP_PLUGIN_BUNDLES)"
PLUGIN_VERSION := $(shell node -p "require('./package.json').version")
PLUGIN_TARBALL ?= $(abspath $(PACK_DIR)/kingsoftcloud-agentkit-studio-$(PLUGIN_VERSION).tgz)
PARITY_LEFT_REMOTE ?= origin
PARITY_LEFT_REF ?= refs/heads/master
PARITY_RIGHT_REMOTE ?= upstream
PARITY_RIGHT_REF ?= refs/heads/main

.PHONY: setup dev doctor cloud-identity
# Sequential sub-makes also keep `make -j setup` from racing patch/build/profile writes.
setup:
	node scripts/development-doctor.mjs --tools-only
	pnpm install --frozen-lockfile
	$(MAKE) dsh-bootstrap
	node scripts/prepare-development.mjs "$(DSH_ROOT)" "$(PATCH_ROOT)" "$(DSH_COMMIT)"
	node scripts/build-product-host.mjs --source "$(DSH_ROOT)" --script build:official
	$(MAKE) profile-install
	$(MAKE) doctor

# web-dev repacks and checks the installed plugin before starting the Host.
dev:
	$(MAKE) web-dev

doctor:
	@profile_dir="$${DSH_HOME:-$$HOME/.dsh}/profiles/$(DSH_PROFILE)"; \
		node scripts/development-doctor.mjs --source "$(DSH_ROOT)" --patches "$(PATCH_ROOT)" \
		--commit "$(DSH_COMMIT)" --profile "$$profile_dir" --archive "$(PLUGIN_TARBALL)"

# Read-only: show the caller actually resolved from the configured signing key.
cloud-identity:
	node scripts/check-cloud-identity.mjs

.PHONY: check dsh-pin-check client-module-gate test pack public-surface-audit secret-scan public-gate ref-parity release-check patch-format-check dsh-bootstrap profile-install profile-check patch-check patch-apply verify-dsh verify-desktop-update verify-desktop-differential verify-desktop-artifact verify-dsh-sdk web-build web-dev web-start \
        desktop-build desktop-dev desktop-start desktop-package-mac-arm64 \
        desktop-package-mac-arm64-dir desktop-package-mac-x64 \
        desktop-package-mac-x64-dir desktop-package-preflight desktop-check-package desktop-package-mac-arm64-unsigned ci clean

.PHONY: desktop-package-win-x64 desktop-package-win-x64-unsigned

check:
	pnpm check

dsh-pin-check:
	node scripts/check-dsh-pin.mjs

# The browser bundle budget is committed so the gate can fail in CI. See
# ci/refactor-client-budget.json for the approved allowance and its history.
client-module-gate:
	node scripts/verify-client-modules.mjs

.PHONY: client-build
client-build:
	pnpm run build:client

test:
	pnpm test

public-surface-audit:
	node scripts/public-surface-audit.mjs

# Shared by the internal forge and GitHub. Keep this target free of remote
# writes; parity is a separate read-only check below.
secret-scan:
	node scripts/secret-scan.mjs

# Sequential sub-makes also keep make -j from packing before source/security
# admission or racing client rebuilds against the audit.
public-gate:
	$(MAKE) public-surface-audit
	node scripts/check-harness-host-imports.mjs
	node scripts/public-history-audit.mjs
	$(MAKE) secret-scan
	$(MAKE) dsh-pin-check
	$(MAKE) patch-manifest-check
	$(MAKE) patch-source-check
	$(MAKE) check
	$(MAKE) patch-format-check
	$(MAKE) pack
	node scripts/check-package.mjs "$(PLUGIN_TARBALL)"
	node scripts/verify-native-mcp-package.mjs "$(PLUGIN_TARBALL)"
	git diff --check

ref-parity:
	PARITY_LEFT_REMOTE="$(PARITY_LEFT_REMOTE)" PARITY_LEFT_REF="$(PARITY_LEFT_REF)" \
	PARITY_RIGHT_REMOTE="$(PARITY_RIGHT_REMOTE)" PARITY_RIGHT_REF="$(PARITY_RIGHT_REF)" \
	node scripts/check-ref-parity.mjs

pack:
	mkdir -p "$(PACK_DIR)"
	pnpm pack --pack-destination "$(PACK_DIR)"

release-check: public-gate

# Build inputs are committed sources, never a copy of a running development checkout.
RUNTIME_SOURCES_DIR ?= $(PACK_DIR)/runtime-sources
.PHONY: runtime-source-stage
runtime-source-stage:
	node scripts/stage-runtime-sources.mjs --studio "$(CURDIR)" --source "$(DSH_ROOT)" \
		--output "$(RUNTIME_SOURCES_DIR)" --commit "$(DSH_COMMIT)" --dsh-version "$(DSH_VERSION)"

patch-format-check:
	node scripts/check-patch-format.mjs "$(PATCH_ROOT)"

.PHONY: patch-manifest-check verify-patched-host
patch-manifest-check:
	node scripts/check-patch-manifest.mjs "$(PATCH_ROOT)" "$(DSH_COMMIT)"

# The offline gate binds exports to the archived maintenance branch. The full
# gate regenerates them with upstream baseline objects and checks ancestry.
.PHONY: patch-source-check patch-source-verify patch-source-import patch-source-export
patch-source-check:
	node scripts/dsh-maintenance-source.mjs check --patches "$(PATCH_ROOT)"

patch-source-verify:
	node scripts/dsh-maintenance-source.mjs check --patches "$(PATCH_ROOT)" --source "$(DSH_ROOT)"

patch-source-import:
	@test -n "$(DSH_MAINTENANCE_ROOT)" || (echo 'Set DSH_MAINTENANCE_ROOT to a new checkout directory' >&2; exit 2)
	node scripts/dsh-maintenance-source.mjs import --patches "$(PATCH_ROOT)" --source "$(DSH_ROOT)" --output "$(DSH_MAINTENANCE_ROOT)"

patch-source-export:
	@test -n "$(DSH_MAINTENANCE_ROOT)" || (echo 'Set DSH_MAINTENANCE_ROOT to the maintenance checkout' >&2; exit 2)
	node scripts/dsh-maintenance-source.mjs export --patches "$(PATCH_ROOT)" --source "$(DSH_MAINTENANCE_ROOT)"

verify-patched-host:
	node scripts/verify-patched-dsh-host.mjs --source "$(DSH_ROOT)" --patches "$(PATCH_ROOT)" \
		--output "$(PACK_DIR)/patched-host" --report "$(PACK_DIR)/patched-host-acceptance.json"

# Fetch the public DSH source only when a collaborator does not already have a
# checkout. The source stays outside this repository; all later host targets
# still use the pinned commit and the versioned patches below.
dsh-bootstrap:
	@if test -e "$(DSH_ROOT)/.git"; then \
		echo "复用已有 DSH checkout：$(DSH_ROOT)"; \
	else \
		test ! -e "$(DSH_ROOT)" || (echo "DSH_ROOT 已存在但不是 Git checkout：$(DSH_ROOT)" >&2; exit 2); \
		mkdir -p "$$(dirname "$(DSH_ROOT)")"; \
		git clone --branch "$(DSH_REF)" --depth 1 "$(DSH_REPO)" "$(DSH_ROOT)"; \
	fi
	@test "$$(git -C "$(DSH_ROOT)" rev-parse HEAD)" = "$(DSH_COMMIT)" || (echo "DSH checkout 不是 $(DSH_VERSION) 基线 $(DSH_COMMIT)" >&2; exit 2)
	cd "$(DSH_ROOT)" && pnpm install --frozen-lockfile

# Install the packed plugin into a DSH profile. This is intentionally
# explicit: it mutates DSH_HOME and must not happen as a side effect of a
# read-only check or a normal package build.
profile-install: pack
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	@test -f "$(PLUGIN_TARBALL)" || (echo "插件包不存在：$(PLUGIN_TARBALL)" >&2; exit 2)
	@profile_dir="$${DSH_HOME:-$$HOME/.dsh}/profiles/$(DSH_PROFILE)"; \
	if test ! -f "$$profile_dir/package.json"; then \
		(cd "$(DSH_ROOT)" && $(DSH_SOURCE_CLI) --profile "$(DSH_PROFILE)" --from-default-profile web --dump-config >/dev/null); \
	fi
	# Keep file: references near the target Profile; long cross-directory refs overflow pnpm cache filenames.
	@set -eo pipefail; digest="$$(shasum -a 256 "$(PLUGIN_TARBALL)" | cut -d ' ' -f 1)"; \
		profile_dir="$${DSH_HOME:-$$HOME/.dsh}/profiles/$(DSH_PROFILE)"; \
		profile_dir="$$(cd "$$profile_dir" && pwd -P)"; \
		input_dir="$$profile_dir/.studio-input/$$digest"; \
		mkdir -p "$$input_dir"; \
		cp "$(PLUGIN_TARBALL)" "$$input_dir/plugin.tgz"; \
		install_path="$$(node scripts/check-profile.mjs --install-path "$$profile_dir" "$(DSH_ROOT)")"; \
		(cd "$(DSH_ROOT)" && PATH="$$install_path" $(DSH_SOURCE_CLI) plugin --profile "$(DSH_PROFILE)" add "file:$$input_dir/plugin.tgz")
	@profile_dir="$${DSH_HOME:-$$HOME/.dsh}/profiles/$(DSH_PROFILE)"; \
		node scripts/check-profile.mjs "$$profile_dir" "$(PLUGIN_VERSION)" "$(PLUGIN_TARBALL)"

# Verify a previously installed profile without mutating DSH_HOME. PROFILE_DIR
# can point at an unpacked release profile when checking a Desktop build.
profile-check:
	@profile_dir="$(PROFILE_DIR)"; \
		if test -z "$$profile_dir"; then profile_dir="$${DSH_HOME:-$$HOME/.dsh}/profiles/$(DSH_PROFILE)"; fi; \
		node scripts/check-profile.mjs "$$profile_dir" "$(PLUGIN_VERSION)"

# Patches are versioned host compatibility inputs, not runtime source. Check
# the exact DSH baseline and a clean checkout before applying any of them.
patch-check:
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	@test -d "$(PATCH_ROOT)" || (echo "补丁目录不存在：$(PATCH_ROOT)" >&2; exit 2)
	@test "$$(git -C "$(DSH_ROOT)" rev-parse HEAD)" = "$(DSH_COMMIT)" || (echo "DSH checkout 不是 $(DSH_VERSION) 基线 $(DSH_COMMIT)" >&2; exit 2)
	@test -z "$$(git -C "$(DSH_ROOT)" status --porcelain)" || (echo "DSH checkout 有未提交改动；请先清理或使用独立 checkout" >&2; exit 2)
	node scripts/check-dsh-patches.mjs "$(DSH_ROOT)" "$(PATCH_ROOT)"

patch-apply: patch-check
	@set -e; for patch in "$(PATCH_ROOT)"/*.patch; do git -C "$(DSH_ROOT)" apply "$$patch"; done

verify-dsh:
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	AGENTKIT_DSH_ROOT="$(DSH_ROOT)" pnpm verify-dsh

.PHONY: verify-dsh-lifecycle verify-dsh-live-runtime
verify-dsh-lifecycle:
	@test "$$(git -C "$(DSH_ROOT)" rev-parse HEAD)" = "$(DSH_COMMIT)" || (echo "DSH checkout 不是固定基线" >&2; exit 2)
	AGENTKIT_DSH_ROOT="$(DSH_ROOT)" pnpm verify-dsh-lifecycle

verify-dsh-live-runtime:
	@test "$$(git -C "$(DSH_ROOT)" rev-parse HEAD)" = "$(DSH_COMMIT)" || (echo "DSH checkout 不是固定基线" >&2; exit 2)
	AGENTKIT_DSH_ROOT="$(DSH_ROOT)" pnpm verify-dsh-live-runtime

.PHONY: verify-studio-plugin-lifecycle verify-studio-desktop-dev
verify-studio-plugin-lifecycle:
	@test "$$(git -C "$(DSH_ROOT)" rev-parse HEAD)" = "$(DSH_COMMIT)" || (echo "DSH checkout 不是固定基线" >&2; exit 2)
	AGENTKIT_DSH_ROOT="$(DSH_ROOT)" pnpm verify-studio-plugin-lifecycle

verify-studio-desktop-dev:
	@test "$$(git -C "$(DSH_ROOT)" rev-parse HEAD)" = "$(DSH_COMMIT)" || (echo "DSH checkout 不是固定基线" >&2; exit 2)
	AGENTKIT_DSH_ROOT="$(DSH_ROOT)" pnpm verify-studio-desktop-dev

verify-desktop-update:
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	@test "$$(git -C "$(DSH_ROOT)" rev-parse HEAD)" = "$(DSH_COMMIT)" || (echo "DSH checkout 不是 $(DSH_VERSION) 基线 $(DSH_COMMIT)" >&2; exit 2)
	AGENTKIT_DSH_ROOT="$(DSH_ROOT)" pnpm verify-desktop-update

verify-desktop-differential:
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	AGENTKIT_DSH_ROOT="$(DSH_ROOT)" pnpm verify-desktop-differential

verify-desktop-artifact:
	@test -n "$(DESKTOP_ARTIFACT_DIR)" || (echo "DESKTOP_ARTIFACT_DIR 必须指向 DMG/ZIP/blockmap 输出目录" >&2; exit 2)
	AGENTKIT_DESKTOP_ARTIFACT_DIR="$(DESKTOP_ARTIFACT_DIR)" pnpm verify-desktop-artifact

verify-dsh-sdk:
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	AGENTKIT_DSH_ROOT="$(DSH_ROOT)" pnpm verify-dsh-sdk

# Build the official DSH web frontend. This does not copy DSH into this repo;
# it verifies the pinned host checkout can produce the browser artifact.
web-build: client-build
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	node scripts/build-product-host.mjs --source "$(DSH_ROOT)" --script build:web

# Install the freshly built plugin even when this entry point is used directly.
# Optional provider packages remain owned by the selected profile.
web-dev: profile-install
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	$(MAKE) doctor
	cd "$(DSH_ROOT)" && DSH_HOME="$${DSH_HOME:-$$HOME/.dsh}" $(DSH_SOURCE_CLI) --profile "$(DSH_PROFILE)" --host "$(DSH_HOST)" --no-open --port "$(DSH_WEB_PORT)"

web-start: web-dev

# Build the official Electron package inputs. Packaging a signed distributable
# remains a macOS-only release concern; this target is the local compile gate.
desktop-build: client-build
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	node scripts/build-product-host.mjs --source "$(DSH_ROOT)" --script build:desktop

# Electron is an optional official host. These targets do not make the plugin
# depend on Electron and do not package Python/KsADK into the app.
desktop-dev:
	$(MAKE) desktop-build
	$(MAKE) desktop-start

desktop-start: client-build
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	cd "$(DSH_ROOT)" && AGENTKIT_DSH_ROOT="$(DSH_ROOT)" DSH_HOME="$${DSH_HOME:-$$HOME/.dsh}" \
		node --import tsx/esm "$(CURDIR)/scripts/start-studio-desktop-dev.mjs"

desktop-package-preflight: pack
	@test -d "$(DSH_ROOT)" || (echo "DSH_ROOT 不存在：$(DSH_ROOT)" >&2; exit 2)
	@$(DESKTOP_PACKAGE) --preflight
	@test -f "$(PLUGIN_TARBALL)" || (echo "插件包不存在：$(PLUGIN_TARBALL)" >&2; exit 2)
	@mkdir -p "$(STUDIO_DESKTOP_INPUT)"
	@cp "$(PLUGIN_TARBALL)" "$(STUDIO_DESKTOP_INPUT)/kingsoftcloud-agentkit-studio-$(PLUGIN_VERSION).tgz"
	node scripts/stage-routemind-desktop-plugin.mjs "$(STUDIO_DESKTOP_INPUT)"

desktop-package-mac-arm64: desktop-package-preflight
	@test "$$(uname -s)" = "Darwin" || (echo "macOS packaging must run on macOS" >&2; exit 2)
	$(DESKTOP_ENV) $(DESKTOP_PACKAGE) --target mac-arm64

# Local artifact uses the official runtime; no release feed or upload record.
desktop-package-mac-arm64-unsigned: desktop-package-preflight
	@test "$$(uname -s)" = "Darwin" || (echo "macOS packaging must run on macOS" >&2; exit 2)
	$(DESKTOP_ENV) $(DESKTOP_PACKAGE) --target mac-arm64 --unsigned

desktop-package-mac-arm64-dir: desktop-package-preflight
	@test "$$(uname -s)" = "Darwin" || (echo "macOS packaging must run on macOS" >&2; exit 2)
	$(DESKTOP_ENV) $(DESKTOP_PACKAGE) --target mac-arm64 --directory

desktop-package-mac-x64: desktop-package-preflight
	@test "$$(uname -s)" = "Darwin" || (echo "macOS packaging must run on macOS" >&2; exit 2)
	$(DESKTOP_ENV) $(DESKTOP_PACKAGE) --target mac-x64

desktop-package-mac-x64-dir: desktop-package-preflight
	@test "$$(uname -s)" = "Darwin" || (echo "macOS packaging must run on macOS" >&2; exit 2)
	$(DESKTOP_ENV) $(DESKTOP_PACKAGE) --target mac-x64 --directory

# Use Git Bash on Windows; the wrapper invokes the actual pnpm CLI without a CMD shell.
desktop-package-win-x64: desktop-package-preflight
	$(DESKTOP_ENV) pnpm exec $(DESKTOP_PACKAGE) --target win-x64

desktop-package-win-x64-unsigned: desktop-package-preflight
	$(DESKTOP_ENV) pnpm exec $(DESKTOP_PACKAGE) --target win-x64 --unsigned

desktop-check-package:
	@test "$$(uname -s)" = "Darwin" || (echo "macOS package checks must run on macOS" >&2; exit 2)
	cd "$(DSH_ROOT)" && pnpm --filter @deepseek-ai/dsh-desktop run check:package

# The public documentation site is a Fumadocs static export with its own
# lockfile. `--ignore-workspace` keeps it out of the root pnpm workspace so the
# plugin package never grows a React toolchain.
docs-site-build:
	cd docs-site && pnpm install --frozen-lockfile --ignore-workspace && \
		NEXT_PUBLIC_BASE_PATH=/agentkit-studio pnpm build:static

docs-site-dev:
	cd docs-site && pnpm install --ignore-workspace && pnpm dev

docs-site-check:
	node --test tests/docs-site-i18n.test.mjs tests/docs-runtime-count.test.mjs tests/docs-agent-engine-api.test.mjs

docs-site-preview: docs-site-build
	cd docs-site && node scripts/preview.mjs 4321

# CI intentionally does not require cloud keys, Codex credentials or a DSH
# checkout. The real node-store probe is a separately enabled integration job.
ci: public-gate

clean:
	@test -d "$(PACK_DIR)" && find "$(PACK_DIR)" -maxdepth 1 -type f -delete || true
