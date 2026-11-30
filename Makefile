.DEFAULT_GOAL := help

PNPM ?= pnpm
SCOPE ?= src/platform/orchestration

.PHONY: help format test typecheck eslint check

help:
	@printf '%s\n' \
	  'Targets (default scope: $(SCOPE)):' \
	  '  make format     Format files under SCOPE' \
	  '  make test       Run Jest tests matching SCOPE' \
	  '  make typecheck  Type-check the whole project' \
	  '  make eslint     Lint TypeScript files under SCOPE' \
	  '  make check      Run typecheck and eslint' \
	  '' \
	  'Override the scope, for example: make test SCOPE=src/modules/iam'

format:
	$(PNPM) exec prettier --write "$(SCOPE)"

test:
	$(PNPM) exec jest --runInBand --testPathPatterns="$(SCOPE)"

typecheck:
	$(PNPM) exec tsc --noEmit

eslint:
	$(PNPM) exec eslint "$(SCOPE)/**/*.ts"

check: typecheck eslint
