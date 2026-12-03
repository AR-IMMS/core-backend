# Core quality gates and release

## Local feedback

- `pnpm lint`: ESLint then architecture check (non-mutating).
- `pnpm lint:architecture`: resolved TypeScript dependency paths.
- `pnpm test:architecture`: checker regression fixtures.
- `pnpm check:all`: typecheck including tests and lint.
- `pnpm format:check`: formatting check.
- `pnpm test:ci`: full Jest suite including previous targeted regressions.

CI runs static analysis, Jest, isolated MongoDB integration/E2E, runtime
package audit, secret scanning, workflow syntax check and Docker build/CVE scan in parallel. `quality-gate`
requires every job to succeed, including jobs that might be cancelled or skipped.
MongoDB tests must use a disposable replica set and a `_test` database.
Do not point these tests at production or Atlas production credentials.

## Architecture boundary

See `MODULE_ARCHITECTURE_GUIDELINES.md` for the authoritative convention.
The checker resolves aliases and relative imports with TypeScript, checks
source imports/re-exports/type references/literal imports, and finds cycles
between business modules. Tests are excluded as they intentionally inspect
implementation details. It does not prove runtime DI correctness, inspect
computed imports, validate every exported symbol, or detect every file cycle.

The initial exact-edge baseline is a transition policy, not approval of the
existing violations. New edges fail, removed edges must be removed from the
baseline in the same PR. Changes to the baseline require architecture review.
Do not regenerate the baseline to silence CI.

Existing snapshot exceptions:
- two IAM authorization decorator deep imports: migrate to public IAM entrypoint;
- one topology contract importing a domain type: replace with a contract-owned type;
- two directions of the existing agent-management/asset-topology module cycle:
  keep the existing coordination until a separate architecture change is accepted;
- three CLI scripts composing the application: intentional bootstrap exceptions.

Module-cycle exceptions are module-pair level, not permission to add private
imports. The checker does not detect new public edges within an already cyclic
pair. A separate refactor is required to remove that cycle.

Core's current architecture guidelines treat 300–400 LOC as a review signal,
not a hard limit; no mechanical file-size enforcement is introduced.

## Publish and consume

Run CI manually with `publish=true` on the reviewed release branch. All quality
jobs must pass. The build job exports the tested image, and a separate job with
`packages: write` loads and publishes that exact artifact. The full commit SHA
tag and registry digest identify the build. Infra selects the digest; Core does
not deploy to the VPS. Do not use `latest` for production.

Enable the `quality-gate` required status check after the first run succeeds.
Keep any old required status until the replacement is observable. The workflow
also runs on the current orchestration feature branch for initial acceptance.
Remove that temporary branch trigger once consolidation is complete.

## Acceptance limits

The build gate checks the Docker image and compiled entry point, not service
readiness. Full-stack runtime, Restate durability and cloud E2E are later system
acceptance gates. Workflow action SHA pinning is a follow-up hardening item. Trivy and Gitleaks
images are digest-pinned; update scanner versions through reviewed changes.
