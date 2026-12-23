
.DEFAULT_GOAL := help

PNPM ?= pnpm
DOCKER ?= docker
SCOPE ?= src/platform/orchestration
ACTIONLINT_IMAGE ?= rhysd/actionlint:1.7.12

.PHONY: help format format-check test test-all typecheck \
        eslint lint architecture test-architecture \
        deadcode deadcode-tsc deadcode-report \
        actionlint build check-all ci lint-code

help:
	@printf '%s\n' \
		'Scoped targets (default: $(SCOPE)):' \
		'  make format             Format scoped files' \
		'  make test               Run scoped Jest tests' \
		'  make eslint             Lint scoped TypeScript files' \
		'' \
		'Project-wide targets:' \
		'  make format-check       Validate formatting' \
		'  make typecheck          Validate TypeScript types' \
		'  make lint               Run full project lint' \
		'  make lint-code          Lint TypeScript code' \
		'  make architecture       Validate architecture boundaries' \
		'  make test-architecture  Test architecture checker' \
		'  make deadcode           Run Knip dead-code scan (compact)' \
		'  make deadcode-tsc       Run tsc unused locals/parameters check' \
		'  make deadcode-report    Write knip-report.txt' \
		'  make actionlint         Validate GitHub Actions workflows' \
		'  make test-all           Run full Jest test suite' \
		'  make build              Build production application' \
		'' \
		'Combined targets:' \
		'  make check-all          All validation checks' \
		'  make ci                 Full local CI checks' \
		'' \
		'Example: make test SCOPE=src/modules/iam'

format:
	$(PNPM) exec prettier --write "$(SCOPE)"

format-check:
	$(PNPM) run format:check

test:
	$(PNPM) exec jest --runInBand --testPathPatterns="$(SCOPE)"

test-all:
	$(PNPM) run test:ci

typecheck:
	$(PNPM) exec tsc --noEmit

deadcode:
	$(PNPM) run deadcode:compact

deadcode-tsc:
	$(PNPM) run deadcode:tsc

deadcode-report:
	$(PNPM) run deadcode:report

lint-code:
	$(PNPM) run lint:code

eslint:
	$(PNPM) exec eslint "$(SCOPE)/**/*.ts"

lint:
	$(PNPM) run lint

architecture:
	$(PNPM) run lint:architecture

test-architecture:
	$(PNPM) run test:architecture

actionlint:
	$(DOCKER) run --rm \
		-v "$(CURDIR):/repo:ro" \
		-w /repo \
		$(ACTIONLINT_IMAGE)

build:
	$(PNPM) run build

check-all: typecheck lint-code architecture

ci: check-all format-check test-architecture actionlint test-all build