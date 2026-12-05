# FM11-A / TA1 — Native invocation foundation

This is test-only code. The real Core HTTP API creates an empty Node and the
signed `FleetLifecycleTest` caller invokes the real private Go service through
Restate. There is no mock Fleet, no production route, no database write from
assertions, and no new dependency. The ordinary Core Dockerfile excludes `test/`.
The dedicated Dockerfile builds only this test caller.

## Quality gates

From the Core repository root, after installing the locked dependencies:

```powershell
pnpm exec jest --runInBand --runTestsByPath test/integration/fleet-durability/contracts/fleet-lifecycle.contract.spec.ts
pnpm check:all
pnpm build
pnpm exec jest --runInBand
```

The existing lockfile pins `@restatedev/restate-sdk` 1.18.4. Use the
`ar-imms-infra` TA1 overlay and runbook to provision the isolated stack and
register the test caller. Do not register it with the normal Restate cluster.

After authenticating against the **isolated** Core API and completing its
mandatory initial password change, inject a valid test access token into the
current process only:

```powershell
$env:DURABILITY_TEST_ENABLED = 'true'
$env:DURABILITY_CORE_TOKEN = Read-Host -MaskInput 'Isolated Core access token'
pnpm exec ts-node test/integration/fleet-durability/smoke.ts
Remove-Item Env:DURABILITY_CORE_TOKEN
Remove-Item Env:DURABILITY_TEST_ENABLED
```

The smoke runner checks the actual Docker project labels, ports, DB names and
persistent volume names before mutating anything. It verifies the real service
manifest, all three private ingress rejections, nullable gate acquisition,
close replay, an unlink conflict on an empty Node, fenced completion, and
historical replay after completion. Database reads inspect only gate/operation
projections and record counts. Each ingress call is a distinct invocation so
business replay is not accidentally satisfied by ingress deduplication.

On failure, retain the fixture ID and operation ID printed by the runner. Do
not automatically reopen a gate or purge a fixture with ambiguous outcomes.
The disposable test database is retained for inspection. The smoke runner does
not enroll a real Agent yet or prove successful technical revocation. TA2 adds
that lifecycle and negative transport coverage; TA3 covers deterministic fault
injection; TA4 covers stress and Agent runtime enforcement. FM11-B remains a
separate full business workflow verification after Core C/D implementation.
