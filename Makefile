.PHONY: help setup check lint format typecheck test vendor-check assets-check build e2e package deb

help: ## Show the available project commands
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z0-9_-]+:.*?## / {printf "  %-16s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

setup: ## Install the pinned npm workspace dependency tree
	npm ci --legacy-peer-deps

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
