# FM11-A: TA2–TA4 verification runbook

This batch extends the accepted TA1 runtime foundation. All services, TLS,
MongoDB and Restate are real. The Node process is a test-only enrollment and
native RPC client; it is not the production Telemetry Agent. Core business
binding synchronization/finalization is intentionally excluded until Phase C/D.
Run only against `ar-imms-durability`. Do not use demo/production assets.

## Gates and prerequisites

- Apply the Core, Fleet and infra patches to the working trees after TA1.
- Keep the isolated TA1 databases, signing identity, registered deployments,
  and volumes. Do not run `down -v`. Refresh the short-lived Core access token.
- Set `DURABILITY_TEST_ENABLED=true` and `DURABILITY_CORE_TOKEN` in the shell.
- Set `DURABILITY_FLEET_CA_FILE` and `DURABILITY_INGRESS_CA_FILE` to absolute
  paths to the two public roots of the **actual local test PKI**. No TLS bypass.
- Run `pnpm exec prettier --write "test/integration/fleet-durability/**/*.ts"`
  (new files are not Prettier-verified here), then `pnpm check:all`, `pnpm build`,
  and `pnpm exec jest --runInBand`. Confirm the TA1 smoke still passes.
- Fleet: `go test ./...`, `go vet ./...`, `golangci-lint run`, `make test-integration`
  (or existing Windows script); run the tagged hook test and compile the tagged binary.
- The runners use fixed test ports and project labels and assert the existing
  TA1 isolation preflight before any mutation. Do not run suites in parallel.
- Test fixtures remain for inspection on failure. Do not auto-open a gate with
  an uncertain outcome. A fresh run creates new unique test assets.

## TA2 — correctness and security

From Core repository root:

```powershell
pnpm exec ts-node test/integration/fleet-durability/correctness.ts
```

Checks: direct private HTTP/2 request identity rejection, private ingress,
removed legacy revoke, mTLS-required route without a client certificate,
real Core topology and invitation APIs, Fleet TLS enrollment/recovery,
exact credential pair, immutable gate/fence, invalid DTO/target conflicts,
closed gate rejection, atomic unlink and cancellation/escrow removal,
canonical replay with new invocation IDs, same/different Agent generations,
and completion to OPEN/CLOSED. Expected terminal line: `TA2 correctness PASS`.

## TA3 — failure recovery

Follow infra `tests/durability/TA2-TA4.md` to build and activate the dedicated
`fm11fault` Fleet image. No production binary accepts fault marker controls.

```powershell
$env:DURABILITY_CRASH_TEST_ENABLED = 'true'
pnpm exec ts-node test/integration/fleet-durability/recovery.ts
```

The runner stops only isolated dependencies and uses a one-shot UUID-specific
filesystem barrier in the fault build. It submits an invocation once,
observes HTTP 470 for a known pending invocation, checks DB state at the exact
boundary, kills/restarts containers, then attaches to the same invocation ID.
The post-commit barrier fires after Mongo WithTransaction returns success and
before the result reaches Restate. Pre-commit checks verify the old state is
visible outside the transaction. Tests cover unavailable Fleet/MongoDB,
three unlink boundaries, post-commit close/complete, and simultaneous
Restate/TypeScript caller/Fleet restart. Expected: `TA3 recovery PASS`.

On failure, inspect the last printed fixture and invocation ID. Restart
stopped test services if necessary; do not delete their persisted journal or
manually complete an uncertain gate. Remove the fault overlay after TA3.

## TA4 — stress and protocol enforcement

Restore ordinary Fleet build. Start isolated OTLP ingress and Gateway; build
native OpAMP probe from Fleet repo (see infra runbook). From Core:

```powershell
$env:DURABILITY_STRESS_PROFILE = 'smoke'
pnpm exec ts-node test/integration/fleet-durability/stress.ts
pnpm exec ts-node test/integration/fleet-durability/runtime.ts
```

Profiles: smoke 2/5, standard 8/20, heavy 32/50 (full-width burst concurrency /
repeated rounds). Refresh Admin token before each suite/profile. The default
smoke is deliberately small; standard and heavy require adequate resources.
Stress validates competing gate ownership, duplicate calls, mismatched fences,
unlink vs completion, two concurrent Nodes, repeated generations and a final
full-width burst; reports p50/p95/p99. No latency SLA is assumed.
Runtime uses a genuine TLS OpAMP WebSocket/protobuf client from the Fleet repo
and OTLP/HTTP JSON metric requests, not mock servers. It checks existing session
reauthorization, 401 reconnect, 401 OTLP after revoke, wrong scope, recovery,
new generation acceptance and unaffected control Agent. Expected: `TA4 stress
PASS` and `TA4 runtime enforcement PASS`.

## Coverage / acceptance limitations

The runners above are a substantial executable subset of the planned acceptance
matrix, not a claim that every scenario is implemented or passed.

| Coverage | Evidence or remaining gate |
|---|---|
| TA1 discovery, nullable contract, private ingress | Prior runtime PASS; generated schema discrepancy still open |
| TA2 B/C/D/E | Automated primary lifecycle, identity and generation scenarios; tagged Mongo integration tests cover malformed stored credential pairs and rollback |
| Missing/expired/legacy/inconsistent credential pair | Existing Fleet integration tests `TestTechnicalUnlinkInconsistentState`, `TestTechnicalUnlinkFences`, `TestTechnicalUnlinkRollback`; verify remaining expired-pair scenario explicitly |
| Malformed JSON / unknown fields / expired correctly signed identity | Additional runtime probes needed; do not infer coverage from malformed JWT |
| Wrong client certificate CN | Existing Fleet mTLS component tests; TA2 tests missing cert, not full alternate-CN runtime |
| TA3 retry and commit gap | Automated listed crash/outage cases; same invocation ID |
| Pause/resume at retry limit, unknown commit reply, graceful drain, journal-after-ack/caller-between-steps | Additional targeted tests needed; not covered by killing arbitrary processes |
| TA4 concurrency | Automated contested lifecycle / completion race / repeated independent Nodes |
| Enrollment-vs-close, HTTP-vs-Restate, retry burst, retention expiry | Existing component coverage where applicable; dedicated distributed tests pending |
| Agent runtime | Real OpAMP/OTLP protocol probes; verify actual native Supervisor/Collector, downstream Prometheus and historical telemetry in D03 or follow-up |
| Core business state/audit | FM11-B after Phase C and D02 |

Never accept FM11-A until remaining required scenarios are addressed and quality
and runtime outputs are reviewed. No status is inferred from patch application.
