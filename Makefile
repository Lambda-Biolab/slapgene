.PHONY: help check-env setup dev launch check lint format typecheck test vendor-check assets-check build e2e package deb

help: ## Show the available project commands
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z0-9_-]+:.*?## / {printf "  %-16s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

check-env: ## Verify the pinned Node.js and npm versions
	@node -e 'const r=[24,13,1], a=process.versions.node.split(".").map(Number); const ok=a[0]>r[0]||(a[0]===r[0]&&(a[1]>r[1]||(a[1]===r[1]&&a[2]>=r[2]))); if(!ok){console.error("Node.js 24.13.1 or newer is required; found "+process.version);process.exit(1);}'
	@node -e 'const a=require("node:child_process").execFileSync("npm",["--version"],{encoding:"utf8"}).trim(); if(a!=="11.8.0"){console.error("npm 11.8.0 is required; found "+a+". Run: npm install -g npm@11.8.0");process.exit(1);}'

setup: check-env ## Verify the toolchain and install the pinned npm workspace dependencies
	npm ci

dev: ## Build the desktop bundles and launch the local Electron app
	npm run dev

launch: ## Launch the already-built Electron app (run make build first)
	@test -f apps/desktop/dist/main/main.mjs || { echo "No build found. Run 'make build' first."; exit 1; }
	npm exec --workspace @slapgene/desktop -- electron .

check: ## Run lint, format, typecheck and all workspace unit tests
	npm run check

lint: ## Run ESLint over the maintained TypeScript workspaces
	npm run lint

format: ## Check the maintained TypeScript formatting
	npm run format:check

typecheck: ## Typecheck all maintained workspaces
	npm run typecheck

test: ## Run all maintained workspace unit tests
	npm test

vendor-check: ## Verify the vendored OVE source manifest and file hashes
	npm exec --workspace @slapgene/formats -- vitest run test/pinned-source.test.ts

assets-check: ## Verify supplied SlapGene artwork checksums
	cd assets/slapgene && sha256sum -c SHA256SUMS
	cmp assets/slapgene/icon.png assets/slapgene/runtime/icon.png
	cmp assets/slapgene/slapgene.svg assets/slapgene/runtime/slapgene.svg
	cmp assets/slapgene/slapgene-dark.svg assets/slapgene/runtime/slapgene-dark.svg
	cmp assets/slapgene/lambda-biolab.png assets/slapgene/runtime/lambda-biolab.png

build: ## Build the Electron application for the current host
	npm run build --workspace @slapgene/desktop

e2e: ## Build and run the full Electron acceptance suite
	@if [ -z "$$DISPLAY" ] && command -v xvfb-run >/dev/null 2>&1; then \
	  xvfb-run -a npm run test:e2e --workspace @slapgene/desktop; \
	else \
	  npm run test:e2e --workspace @slapgene/desktop; \
	fi

package: ## Build and inspect the host-platform directory artifact
	npm run package --workspace @slapgene/desktop

deb: ## Build a Linux .deb from the verified Linux/x64 directory artifact
	npm run package:deb --workspace @slapgene/desktop
