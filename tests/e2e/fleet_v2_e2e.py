#!/usr/bin/env python3
"""Live E2E acceptance + 8 negative/race-condition test suite for AR-IMMS Fleet V2."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import secrets
import ssl
import subprocess
import sys
import time
from typing import Any
import urllib.error
import urllib.request
import uuid

WORKSPACE_ROOT = Path(__file__).resolve().parents[3]
CORE_URL = os.environ.get("AR_IMMS_CORE_URL", "http://127.0.0.1:18080")
FLEET_HTTP_URL = os.environ.get("AR_IMMS_FLEET_HTTP_URL", "https://127.0.0.1:28081")
OPAMP_WSS_URL = os.environ.get("AR_IMMS_OPAMP_WSS_URL", "wss://127.0.0.1:28082/v1/opamp")
OTLP_ENDPOINT = os.environ.get("AR_IMMS_OTLP_ENDPOINT", "https://127.0.0.1:14319/v1/metrics")
NATS_MONITOR_URL = os.environ.get("AR_IMMS_NATS_MONITOR_URL", "http://127.0.0.1:8222")

IDENTIFIER = os.environ.get("AR_IMMS_E2E_IDENTIFIER", "it-admin@example.test")
FLEET_REPO = Path(os.environ.get("AR_IMMS_FLEET_REPO", str(WORKSPACE_ROOT / "fleet-manager")))
INFRA_REPO = Path(os.environ.get("AR_IMMS_INFRA_REPO", str(WORKSPACE_ROOT / "ar-imms-infra")))

def _resolve_password() -> str:
    val = os.environ.get("AR_IMMS_E2E_PASSWORD", "")
    if val:
        return val
    core_env = INFRA_REPO / "deploy" / "env" / "core.env"
    if core_env.is_file():
        for line in core_env.read_text(encoding="utf-8", errors="replace").splitlines():
            if line.startswith("IAM_BOOTSTRAP_ADMIN_PASSWORD="):
                return line.split("=", 1)[1].strip().strip("\"").strip("\x27")
    raise RuntimeError("Set AR_IMMS_E2E_PASSWORD before running fleet_v2_e2e.py")

LOG_DIR = Path(__file__).resolve().parents[2] / ".tmp-e2e"
LOG_DIR.mkdir(parents=True, exist_ok=True)
LOG_PATH = LOG_DIR / "fleet_v2_e2e_log.json"
SIM_LOG_PATH = LOG_DIR / "fleet_sim.log"
SAMPLE_CONFIG = FLEET_REPO / "cmd" / "fleet-sim" / "configs" / "host-metrics-default.yaml"
INGRESS_CLIENT_CERT = Path(os.environ.get("AR_IMMS_INGRESS_CLIENT_CERT", str(INFRA_REPO / "generated" / "pki-three" / "ingress" / "client.crt")))
INGRESS_CLIENT_KEY = Path(os.environ.get("AR_IMMS_INGRESS_CLIENT_KEY", str(INFRA_REPO / "generated" / "pki-three" / "ingress" / "client.key")))

INSECURE_SSL = ssl._create_unverified_context()
INTROSPECT_MTLS_SSL = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
INTROSPECT_MTLS_SSL.check_hostname = False
INTROSPECT_MTLS_SSL.verify_mode = ssl.CERT_NONE
INTROSPECT_MTLS_SSL.load_cert_chain(certfile=str(INGRESS_CLIENT_CERT), keyfile=str(INGRESS_CLIENT_KEY))

SECRET_KEYS = {
    "access_token",
    "refresh_token",
    "password",
    "invitation_token",
    "credential",
    "recovery_proof",
    "token",
}


def redact(obj: Any) -> Any:
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if k in SECRET_KEYS and isinstance(v, str) and len(v) > 8:
                out[k] = v[:4] + "...<REDACTED>"
            else:
                out[k] = redact(v)
        return out
    if isinstance(obj, list):
        return [redact(x) for x in obj]
    return obj


class Recorder:
    def __init__(self) -> None:
        self.steps: list[dict[str, Any]] = []

    def add(
        self,
        step: str,
        method: str,
        url: str,
        status: int,
        latency_ms: float,
        req_body: Any = None,
        resp_body: Any = None,
        resp_headers: dict[str, str] | None = None,
        note: str = "",
    ) -> None:
        entry = {
            "step": step,
            "method": method,
            "url": url,
            "status": status,
            "latency_ms": round(latency_ms, 1),
            "request_body": redact(req_body),
            "response_body": redact(resp_body),
            "response_headers": resp_headers or {},
            "note": note,
        }
        self.steps.append(entry)
        print(f"[PASS] {step} | {method} {url} -> {status} ({latency_ms:.0f}ms)" + (f" | {note}" if note else ""))


def http_json(
    method: str,
    url: str,
    body: Any = None,
    headers: dict[str, str] | None = None,
    timeout: float = 15.0,
    ssl_ctx: ssl.SSLContext | None = None,
) -> tuple[int, dict[str, str], Any, float]:
    hdrs = dict(headers or {})
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    t0 = time.perf_counter()
    try:
        ctx = ssl_ctx if ssl_ctx is not None else (INSECURE_SSL if url.startswith("https://") else None)
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            elapsed = (time.perf_counter() - t0) * 1000
            r_hdrs = {k.lower(): v for k, v in resp.headers.items()}
            parsed = json.loads(raw) if raw.strip() else None
            return resp.status, r_hdrs, parsed, elapsed
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        elapsed = (time.perf_counter() - t0) * 1000
        r_hdrs = {k.lower(): v for k, v in err.headers.items()}
        try:
            parsed = json.loads(raw) if raw.strip() else None
        except json.JSONDecodeError:
            parsed = raw
        return err.code, r_hdrs, parsed, elapsed


def poll_until(desc: str, timeout_s: float, interval_s: float, fn):
    deadline = time.time() + timeout_s
    last_err = None
    while time.time() < deadline:
        try:
            ok, val = fn()
            if ok:
                return val
        except Exception as exc:  # noqa: BLE001
            last_err = exc
        time.sleep(interval_s)
    raise RuntimeError(f"Timeout waiting for {desc} after {timeout_s}s (last={last_err})")


def nats_stream_counts() -> dict[str, int]:
    status, _, body, _ = http_json("GET", f"{NATS_MONITOR_URL}/jsz?streams=true")
    if status != 200 or not isinstance(body, dict):
        raise RuntimeError(f"NATS /jsz failed: status={status}, body={body}")
    counts: dict[str, int] = {}
    for acc in body.get("account_details", []):
        for st in acc.get("stream_detail", []):
            counts[st["name"]] = int(st.get("state", {}).get("messages", 0))
    return counts


def assert_summary_v2_invariants(body: dict[str, Any]) -> None:
    data = body.get("data", {})
    assert set(data.keys()) == {"generated_at", "lifecycle", "connectivity", "configuration"}, (
        f"Unexpected summary top-level keys: {set(data.keys())}"
    )
    lc = data["lifecycle"]
    conn = data["connectivity"]
    cfg = data["configuration"]

    assert set(lc["by_trust_status"].keys()) == {"ACTIVE", "REVOKED"}, f"Bad by_trust_status keys: {lc['by_trust_status']}"
    assert set(conn["by_status"].keys()) == {"ONLINE", "OFFLINE"}, f"Bad connectivity keys: {conn['by_status']}"
    assert set(cfg["by_state"].keys()) == {"CONVERGED", "PENDING", "ERROR", "UNASSIGNED"}, (
        f"Bad configuration.by_state keys: {cfg['by_state']}"
    )

    active = lc["by_trust_status"]["ACTIVE"]
    revoked = lc["by_trust_status"]["REVOKED"]
    total = lc["total_agents"]
    online = conn["by_status"]["ONLINE"]
    offline = conn["by_status"]["OFFLINE"]
    stale = conn["stale_24h"]
    online_rate = conn["online_rate"]
    by_state = cfg["by_state"]

    assert active + revoked == total, f"ACTIVE({active}) + REVOKED({revoked}) != total_agents({total})"
    assert online + offline == active, f"ONLINE({online}) + OFFLINE({offline}) != ACTIVE({active})"
    assert stale <= offline, f"stale_24h({stale}) > OFFLINE({offline})"
    assert lc["active_nodes"] <= active, f"active_nodes({lc['active_nodes']}) > ACTIVE({active})"
    assert lc["recently_enrolled_24h"] <= total, f"recently_enrolled_24h({lc['recently_enrolled_24h']}) > total({total})"
    assert (
        by_state["CONVERGED"] + by_state["PENDING"] + by_state["ERROR"] + by_state["UNASSIGNED"] == active
    ), f"config states sum != ACTIVE({active}): {by_state}"

    expected_rate = round(online / active, 4) if active > 0 else 0
    assert abs(online_rate - expected_rate) <= 1e-9, f"online_rate={online_rate}, expected={expected_rate}"


def main() -> int:
    rec = Recorder()
    run_tag = uuid.uuid4().hex[:8]
    token = ""
    sim_proc: subprocess.Popen[str] | None = None
    cleanup_assocs: list[str] = []
    created_policies: list[str] = []

    def auth_headers(extra: dict[str, str] | None = None) -> dict[str, str]:
        h = {"Authorization": f"Bearer {token}"}
        if extra:
            h.update(extra)
        return h

    try:
        # 0. Pre-flight
        st, _, body, ms = http_json("GET", f"{CORE_URL}/health/ready")
        assert st == 200 and body.get("status") == "ok", f"Core not ready: {st} {body}"
        rec.add("00_core_ready", "GET", f"{CORE_URL}/health/ready", st, ms, resp_body=body)

        st, hdrs, body, ms = http_json("GET", f"{FLEET_HTTP_URL}/health/ready")
        assert st == 200 and body.get("status") == "ready", f"Fleet not ready: {st} {body}"
        rec.add("00_fleet_ready", "GET", f"{FLEET_HTTP_URL}/health/ready", st, ms, resp_body=body, resp_headers={"x-request-id": hdrs.get("x-request-id", "")})

        nats_before = nats_stream_counts()
        rec.add("00_nats_before", "GET", f"{NATS_MONITOR_URL}/jsz?streams=true", 200, 0.0, resp_body=nats_before)

        # 1. Login
        login_req = {"identifier": IDENTIFIER, "password": _resolve_password()}
        st, _, body, ms = http_json("POST", f"{CORE_URL}/api/v1/auth/login", login_req)
        assert st in (200, 201), f"Login failed ({st}): {body}"
        token = body["data"]["access_token"]
        rec.add("01_auth_login", "POST", f"{CORE_URL}/api/v1/auth/login", st, ms, req_body=login_req, resp_body=body)

        # Baseline existing agents
        st, _, existing_agents_resp, _ = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents?limit=50", headers=auth_headers())
        assert st == 200, f"List agents failed ({st}): {existing_agents_resp}"
        existing_agent_ids = {a["agent_id"] for a in existing_agents_resp.get("data", [])}

        # =====================================================================
        # FLOW (a): Topology Node -> Case 6 (If-Match 409) -> Invitation/Cancel -> Case 2 (Exchange after Cancel) -> Case 1 (OTLP Introspect + Revoke)
        # =====================================================================
        st, _, dc, ms = http_json("GET", f"{CORE_URL}/api/v1/asset-topology/data-centers/default", headers=auth_headers())
        assert st == 200, f"Get default DC failed ({st}): {dc}"
        dc_id = dc["data"]["id"]
        rec.add("a1_default_dc", "GET", f"{CORE_URL}/api/v1/asset-topology/data-centers/default", st, ms, resp_body=dc)

        site_req = {"name": f"e2e-v2-site-{run_tag}"}
        st, _, site, ms = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/data-centers/{dc_id}/sites", site_req, auth_headers())
        assert st == 201, f"Create site failed ({st}): {site}"
        site_id = site["data"]["id"]
        rec.add("a2_create_site", "POST", f"{CORE_URL}/api/v1/asset-topology/data-centers/{dc_id}/sites", st, ms, req_body=site_req, resp_body=site)

        room_req = {"name": f"e2e-v2-room-{run_tag}", "width_mm": 100000, "depth_mm": 20000, "grid_snap_mm": 1000}
        st, _, room, ms = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/sites/{site_id}/rooms", room_req, auth_headers())
        assert st == 201, f"Create room failed ({st}): {room}"
        room_id = room["data"]["id"]
        rec.add("a3_create_room", "POST", f"{CORE_URL}/api/v1/asset-topology/sites/{site_id}/rooms", st, ms, req_body=room_req, resp_body=room)

        st, _, room_map, ms = http_json("GET", f"{CORE_URL}/api/v1/asset-topology/rooms/{room_id}/map", headers=auth_headers())
        assert st == 200, f"Get room map failed ({st}): {room_map}"
        layout_rev = str(int(room_map["data"].get("layout_revision", 0)))

        rack_req = {"name": f"e2e-v2-rack-{run_tag}", "column": 0, "row": 0, "rotation": 0, "u_capacity": 42}
        st, _, rack, ms = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/rooms/{room_id}/racks", rack_req, auth_headers({"If-Match": f'"{layout_rev}"'}))
        assert st == 201, f"Create rack failed ({st}): {rack}"
        rack_id = rack["data"]["id"]
        rec.add("a4_create_rack", "POST", f"{CORE_URL}/api/v1/asset-topology/rooms/{room_id}/racks", st, ms, req_body=rack_req, resp_body=rack)

        # Case 6: Optimistic Lock (If-Match stale -> 412 Precondition Failed)
        stale_rack_req = {"name": f"e2e-v2-rack-stale-{run_tag}", "column": 4, "row": 0, "rotation": 0, "u_capacity": 42}
        st, _, stale_resp, ms = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/rooms/{room_id}/racks", stale_rack_req, auth_headers({"If-Match": f'"{layout_rev}"'}))
        assert st == 412 and stale_resp.get("code") == "ROOM_LAYOUT_REVISION_CONFLICT", f"Expected 412 ROOM_LAYOUT_REVISION_CONFLICT on stale If-Match, got {st}: {stale_resp}"
        rec.add("n1_case6_if_match_stale_412", "POST", f"{CORE_URL}/api/v1/asset-topology/rooms/{room_id}/racks", st, ms, req_body=stale_rack_req, resp_body=stale_resp)

        node_req = {"name": f"e2e-v2-node-{run_tag}", "asset_type": "NODE"}
        st, _, asset, ms = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/assets", node_req, auth_headers())
        assert st == 201, f"Create node asset failed ({st}): {asset}"
        node_id = asset["data"]["id"]
        rec.add("a5_create_asset", "POST", f"{CORE_URL}/api/v1/asset-topology/assets", st, ms, req_body=node_req, resp_body=asset)

        place_req = {"rack_id": rack_id, "u_position": 1}
        st, _, placed, ms = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/assets/{node_id}/placement", place_req, auth_headers())
        assert st in (200, 201), f"Place asset failed ({st}): {placed}"
        rec.add("a6_place_asset", "POST", f"{CORE_URL}/api/v1/asset-topology/assets/{node_id}/placement", st, ms, req_body=place_req, resp_body=placed)

        # Invitation + Cancel (204)
        inv1_req = {"node_id": node_id}
        st, hdrs, inv1, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/invitations", inv1_req, auth_headers({"Idempotency-Key": str(uuid.uuid4())}))
        assert st == 201, f"Create invitation 1 failed ({st}): {inv1}"
        assert "operation_id" not in inv1["data"], f"Unexpected operation_id in invitation: {inv1}"
        inv1_id = inv1["data"]["invitation_id"]
        inv1_token = inv1["data"]["invitation_token"]
        rec.add("a7_create_invitation_to_cancel", "POST", f"{CORE_URL}/api/v1/fleet/invitations", st, ms, req_body=inv1_req, resp_body=inv1, resp_headers={"cache-control": hdrs.get("cache-control", "")})

        st, _, del_body, ms = http_json("DELETE", f"{CORE_URL}/api/v1/fleet/invitations/{inv1_id}", headers=auth_headers())
        assert st == 204 and del_body is None, f"Delete invitation failed ({st}): {del_body}"
        rec.add("a8_cancel_invitation_204", "DELETE", f"{CORE_URL}/api/v1/fleet/invitations/{inv1_id}", st, ms)

        # Case 2: Exchange after Cancel -> 401 INVITATION_REJECTED (or 410 if expired)
        ex_cancelled_req = {
            "enrollment_attempt_id": str(uuid.uuid4()),
            "agent_id": str(uuid.uuid4()),
            "invitation_token": inv1_token,
            "recovery_proof": secrets.token_hex(32),
        }
        st, _, ex_cancelled_resp, ms = http_json("POST", f"{FLEET_HTTP_URL}/v1/enrollment/exchanges", ex_cancelled_req)
        assert st == 401 and ex_cancelled_resp.get("code") == "INVITATION_REJECTED", (
            f"Expected 401 INVITATION_REJECTED on cancelled invitation exchange, got {st}: {ex_cancelled_resp}"
        )
        rec.add("n2_case2_exchange_after_cancel", "POST", f"{FLEET_HTTP_URL}/v1/enrollment/exchanges", st, ms, req_body=ex_cancelled_req, resp_body=ex_cancelled_resp)

        # Invitation 2 -> Direct Exchange on Fleet Manager -> NATS sync
        st, _, inv2, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/invitations", {"node_id": node_id}, auth_headers({"Idempotency-Key": str(uuid.uuid4())}))
        assert st == 201, f"Create invitation 2 failed ({st}): {inv2}"
        inv2_token = inv2["data"]["invitation_token"]
        rec.add("a9_create_invitation", "POST", f"{CORE_URL}/api/v1/fleet/invitations", st, ms, req_body={"node_id": node_id}, resp_body=inv2)

        agent_a_id = str(uuid.uuid4())
        ex_req = {
            "enrollment_attempt_id": str(uuid.uuid4()),
            "agent_id": agent_a_id,
            "invitation_token": inv2_token,
            "recovery_proof": secrets.token_hex(32),
        }
        st, hdrs, ex_resp, ms = http_json("POST", f"{FLEET_HTTP_URL}/v1/enrollment/exchanges", ex_req)
        assert st == 201, f"Fleet enrollment exchange failed ({st}): {ex_resp}"
        otlp_token_a = ex_resp["otlp_credential"]["credential"]
        rec.add("a10_fleet_exchange", "POST", f"{FLEET_HTTP_URL}/v1/enrollment/exchanges", st, ms, req_body=ex_req, resp_body=ex_resp, resp_headers={"x-request-id": hdrs.get("x-request-id", "")})

        def check_nats_assoc():
            s, _, b, m = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents/{agent_a_id}", headers=auth_headers())
            if s != 200 or not isinstance(b, dict):
                return False, None
            d = b.get("data", {})
            assoc = d.get("asset_association") or {}
            if d.get("trust_status") == "ACTIVE" and assoc.get("association_status") == "ACTIVE":
                return True, (s, b, m)
            return False, d

        st, agent_a_view, ms = poll_until("NATS fleet.enrollment.completed sync", 20.0, 0.5, check_nats_assoc)
        assoc_a_id = agent_a_view["data"]["asset_association"]["asset_association_id"]
        cleanup_assocs.append(assoc_a_id)
        rec.add("a11_verify_nats_agent_view", "GET", f"{CORE_URL}/api/v1/fleet/agents/{agent_a_id}", st, ms, resp_body=agent_a_view, note="Synced via NATS fleet.enrollment.completed")

        # Case 1 (Part A): OTLP introspection active BEFORE revoke
        st, _, intro_active, ms = http_json(
            "POST",
            f"{FLEET_HTTP_URL}/internal/v1/otlp/credentials/introspect",
            {"token": otlp_token_a},
            ssl_ctx=INTROSPECT_MTLS_SSL,
        )
        assert st == 200 and intro_active.get("active") is True and intro_active.get("agent_id") == agent_a_id, (
            f"Expected active=true before revoke: {st} {intro_active}"
        )
        rec.add("n3a_case1_otlp_introspect_active", "POST", f"{FLEET_HTTP_URL}/internal/v1/otlp/credentials/introspect", st, ms, req_body={"token": otlp_token_a}, resp_body=intro_active)

        # Case 1 (Part B): Unlink agent_a -> poll REVOKED -> introspect active: false + otlp-ingress 401
        st, _, ul_a, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/asset-associations/{assoc_a_id}/unlink", headers=auth_headers())
        assert st == 204 and ul_a is None, f"Unlink agent_a failed ({st}): {ul_a}"
        cleanup_assocs.remove(assoc_a_id)
        rec.add("n3b_case1_unlink_agent_a_204", "POST", f"{CORE_URL}/api/v1/fleet/asset-associations/{assoc_a_id}/unlink", st, ms)

        def check_agent_a_revoked():
            s, _, b, m = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents/{agent_a_id}", headers=auth_headers())
            if s != 200:
                return False, None
            d = b.get("data", {})
            if d.get("trust_status") == "REVOKED" and (d.get("asset_association") or {}).get("association_status") == "REVOKED":
                return True, (s, b, m)
            return False, d

        poll_until("agent_a REVOKED", 20.0, 0.5, check_agent_a_revoked)

        st, _, intro_revoked, ms = http_json(
            "POST",
            f"{FLEET_HTTP_URL}/internal/v1/otlp/credentials/introspect",
            {"token": otlp_token_a},
            ssl_ctx=INTROSPECT_MTLS_SSL,
        )
        assert st == 200 and intro_revoked.get("active") is False, f"Expected active=false after revoke: {st} {intro_revoked}"
        rec.add("n3c_case1_otlp_introspect_revoked", "POST", f"{FLEET_HTTP_URL}/internal/v1/otlp/credentials/introspect", st, ms, req_body={"token": otlp_token_a}, resp_body=intro_revoked)

        st, _, otlp_rej, ms = http_json(
            "POST",
            OTLP_ENDPOINT,
            {},
            headers={"Authorization": f"Bearer {otlp_token_a}", "Content-Type": "application/json"},
        )
        assert st == 401, f"Expected 401 from otlp-ingress after revoke, got {st}: {otlp_rej}"
        rec.add("n3d_case1_otlp_ingress_401", "POST", OTLP_ENDPOINT, st, ms, req_body={}, resp_body=otlp_rej)

        # =====================================================================
        # Case 7 (Part A): Idempotency-Key Conflict on Invitation (409)
        # =====================================================================
        st, _, node_idem_resp, _ = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/assets", {"name": f"e2e-v2-idem-{run_tag}", "asset_type": "NODE"}, auth_headers())
        assert st == 201, f"Create node_idem failed: {st} {node_idem_resp}"
        node_idem_id = node_idem_resp["data"]["id"]
        st, _, _, _ = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/assets/{node_idem_id}/placement", {"rack_id": rack_id, "u_position": 3}, auth_headers())
        assert st in (200, 201)

        idem_key_inv = f"e2e-idem-{uuid.uuid4().hex[:16]}"
        st, _, idem_inv_ok, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/invitations", {"node_id": node_idem_id}, auth_headers({"Idempotency-Key": idem_key_inv}))
        assert st == 201, f"Idem inv initial failed: {st} {idem_inv_ok}"
        st, _, idem_inv_conflict, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/invitations", {"node_id": node_id}, auth_headers({"Idempotency-Key": idem_key_inv}))
        assert st == 409, f"Expected 409 on invitation idempotency conflict, got {st}: {idem_inv_conflict}"
        rec.add("n4a_case7_idem_invitation_conflict_409", "POST", f"{CORE_URL}/api/v1/fleet/invitations", st, ms, req_body={"node_id": node_id}, resp_body=idem_inv_conflict)
        http_json("DELETE", f"{CORE_URL}/api/v1/fleet/invitations/{idem_inv_ok['data']['invitation_id']}", headers=auth_headers())

        # =====================================================================
        # Case 4: Asset Lifecycle Cascade (Retire while placed -> 409; Unmap -> 204 -> auto-REVOKED)
        # =====================================================================
        st, _, node_cas_resp, _ = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/assets", {"name": f"e2e-v2-cascade-{run_tag}", "asset_type": "NODE"}, auth_headers())
        assert st == 201
        node_cas_id = node_cas_resp["data"]["id"]
        st, _, _, _ = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/assets/{node_cas_id}/placement", {"rack_id": rack_id, "u_position": 2}, auth_headers())
        assert st in (200, 201)

        st, _, inv_cas, _ = http_json("POST", f"{CORE_URL}/api/v1/fleet/invitations", {"node_id": node_cas_id}, auth_headers({"Idempotency-Key": str(uuid.uuid4())}))
        assert st == 201
        cas_agent_id = str(uuid.uuid4())
        st, _, _, _ = http_json("POST", f"{FLEET_HTTP_URL}/v1/enrollment/exchanges", {
            "enrollment_attempt_id": str(uuid.uuid4()),
            "agent_id": cas_agent_id,
            "invitation_token": inv_cas["data"]["invitation_token"],
            "recovery_proof": secrets.token_hex(32),
        })
        assert st == 201

        def check_cas_active():
            s, _, b, _ = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents/{cas_agent_id}", headers=auth_headers())
            if s != 200:
                return False, None
            d = b.get("data", {})
            return (d.get("trust_status") == "ACTIVE" and (d.get("asset_association") or {}).get("association_status") == "ACTIVE"), b

        poll_until("cascade agent ACTIVE", 20.0, 0.5, check_cas_active)

        st, _, retire_placed, ms = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/assets/{node_cas_id}/retire", {}, auth_headers())
        assert st == 409, f"Expected 409 when retiring placed asset, got {st}: {retire_placed}"
        rec.add("n5a_case4_retire_placed_409", "POST", f"{CORE_URL}/api/v1/asset-topology/assets/{node_cas_id}/retire", st, ms, req_body={}, resp_body=retire_placed)

        st, _, unmap_body, ms = http_json("DELETE", f"{CORE_URL}/api/v1/asset-topology/assets/{node_cas_id}/placement", headers=auth_headers())
        assert st == 204 and unmap_body is None, f"Expected 204 unmapping placed asset, got {st}: {unmap_body}"
        rec.add("n5b_case4_unmap_204", "DELETE", f"{CORE_URL}/api/v1/asset-topology/assets/{node_cas_id}/placement", st, ms)

        def check_cas_revoked():
            s, _, b, m = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents/{cas_agent_id}", headers=auth_headers())
            if s != 200:
                return False, None
            d = b.get("data", {})
            if d.get("trust_status") == "REVOKED" and (d.get("asset_association") or {}).get("association_status") == "REVOKED":
                return True, (s, b, m)
            return False, d

        st, cas_rev_view, ms = poll_until("cascade agent auto-REVOKED after unmap", 20.0, 0.5, check_cas_revoked)
        rec.add("n5c_case4_auto_revoked", "GET", f"{CORE_URL}/api/v1/fleet/agents/{cas_agent_id}", st, ms, resp_body=cas_rev_view, note="Auto-revoked via unmap cascade")

        st, _, retire_ok, ms = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/assets/{node_cas_id}/retire", {}, auth_headers())
        assert st == 204 and retire_ok is None, f"Expected 204 retiring unmapped asset, got {st}: {retire_ok}"
        rec.add("n5d_case4_retire_after_unmap_204", "POST", f"{CORE_URL}/api/v1/asset-topology/assets/{node_cas_id}/retire", st, ms)

        # =====================================================================
        # Case 3: Race Condition Enroll vs Unmap/Retire (SELF_HEAL_REVOKED)
        # =====================================================================
        race_landed = False
        for attempt in range(3):
            st, _, node_race_resp, _ = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/assets", {"name": f"e2e-v2-race-{attempt}-{run_tag}", "asset_type": "NODE"}, auth_headers())
            assert st == 201
            node_race_id = node_race_resp["data"]["id"]
            st, _, _, _ = http_json("POST", f"{CORE_URL}/api/v1/asset-topology/assets/{node_race_id}/placement", {"rack_id": rack_id, "u_position": 4 + attempt}, auth_headers())
            assert st in (200, 201)

            st, _, inv_race, _ = http_json("POST", f"{CORE_URL}/api/v1/fleet/invitations", {"node_id": node_race_id}, auth_headers({"Idempotency-Key": str(uuid.uuid4())}))
            assert st == 201
            inv_race_token = inv_race["data"]["invitation_token"]
            race_agent_id = str(uuid.uuid4())

            def do_unmap():
                return http_json("DELETE", f"{CORE_URL}/api/v1/asset-topology/assets/{node_race_id}/placement", headers=auth_headers())

            def do_exchange():
                time.sleep(0.01)
                return http_json("POST", f"{FLEET_HTTP_URL}/v1/enrollment/exchanges", {
                    "enrollment_attempt_id": str(uuid.uuid4()),
                    "agent_id": race_agent_id,
                    "invitation_token": inv_race_token,
                    "recovery_proof": secrets.token_hex(32),
                })

            with ThreadPoolExecutor(max_workers=2) as pool:
                fut_unmap = pool.submit(do_unmap)
                fut_ex = pool.submit(do_exchange)
                st_u, _, body_u, ms_u = fut_unmap.result()
                st_e, _, body_e, ms_e = fut_ex.result()

            assert st_u == 204, f"Unmap in race failed: {st_u} {body_u}"
            if st_e == 201:
                rec.add("n6a_case3_race_unmap_204", "DELETE", f"{CORE_URL}/api/v1/asset-topology/assets/{node_race_id}/placement", st_u, ms_u)
                rec.add("n6b_case3_race_exchange_201", "POST", f"{FLEET_HTTP_URL}/v1/enrollment/exchanges", st_e, ms_e, resp_body=body_e, note="Exchange completed after unmap triggered")

                def check_race_self_healed():
                    s, _, b, m = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents/{race_agent_id}", headers=auth_headers())
                    if s != 200:
                        return False, None
                    d = b.get("data", {})
                    if d.get("trust_status") == "REVOKED":
                        return True, (s, b, m)
                    return False, d

                st_r, race_rev_view, ms_r = poll_until("race agent SELF_HEAL_REVOKED", 25.0, 0.5, check_race_self_healed)
                rec.add("n6c_case3_race_self_heal_revoked", "GET", f"{CORE_URL}/api/v1/fleet/agents/{race_agent_id}", st_r, ms_r, resp_body=race_rev_view, note="Compensated via FleetEnrollmentNatsConsumer self-heal")

                st_al, _, race_assocs, _ = http_json("GET", f"{CORE_URL}/api/v1/fleet/asset-associations?node_id={node_race_id}", headers=auth_headers())
                assert st_al == 200
                active_race_assocs = [x for x in race_assocs.get("data", []) if x.get("association_status") == "ACTIVE"]
                assert len(active_race_assocs) == 0, f"Unexpected ACTIVE associations after race self-heal: {active_race_assocs}"
                race_landed = True
                break
        assert race_landed, "Could not land post-unmap 201 exchange race window within 3 attempts"

        # =====================================================================
        # FLOW (b) + Case 5 (Policy & Manual Lock) + Case 7b (Deployment Idempotency) + Case 8 (Summary)
        # =====================================================================
        sim_env = os.environ.copy()
        sim_env["GOTOOLCHAIN"] = "auto"
        sim_cmd = [
            "go", "run", "./cmd/fleet-sim",
            "--count", "3",
            "--bootstrap-mode", "core",
            "--core-url", CORE_URL,
            "--core-token", token,
            "--fleet-http-url", FLEET_HTTP_URL,
            "--opamp-url-override", OPAMP_WSS_URL,
            "--insecure-tls",
            "--otlp-endpoint", OTLP_ENDPOINT,
        ]
        sim_log_file = SIM_LOG_PATH.open("w", encoding="utf-8")
        sim_proc = subprocess.Popen(
            sim_cmd,
            cwd=str(FLEET_REPO),
            env=sim_env,
            stdout=sim_log_file,
            stderr=subprocess.STDOUT,
            text=True,
        )

        def wait_three_sim_agents():
            if sim_proc.poll() is not None:
                raise RuntimeError(f"fleet-sim exited prematurely with code {sim_proc.returncode}; see {SIM_LOG_PATH}")
            s, _, b, _ = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents?limit=50", headers=auth_headers())
            if s != 200:
                return False, None
            new_agents = [
                a for a in b.get("data", [])
                if a["agent_id"] not in existing_agent_ids
                and a["agent_id"] not in {agent_a_id, cas_agent_id}
                and a.get("trust_status") == "ACTIVE"
                and (a.get("asset_association") or {}).get("association_status") == "ACTIVE"
            ]
            if len(new_agents) < 3:
                return False, None
            for a in new_agents[:3]:
                rs, _, rt, _ = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents/{a['agent_id']}/runtime", headers=auth_headers())
                if rs != 200 or not rt.get("data", {}).get("live"):
                    return False, None
            return True, new_agents[:3]

        sim_agents = poll_until("3 live fleet-sim OpAMP agents", 60.0, 1.0, wait_three_sim_agents)
        sim0_id, sim0_assoc = sim_agents[0]["agent_id"], sim_agents[0]["asset_association"]["asset_association_id"]
        sim1_id, sim1_assoc = sim_agents[1]["agent_id"], sim_agents[1]["asset_association"]["asset_association_id"]
        sim2_id, sim2_assoc = sim_agents[2]["agent_id"], sim_agents[2]["asset_association"]["asset_association_id"]
        cleanup_assocs.extend([sim0_assoc, sim1_assoc, sim2_assoc])

        st, _, rt_view, ms = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents/{sim0_id}/runtime", headers=auth_headers())
        assert st == 200
        rec.add("b1_sim_agent_runtime", "GET", f"{CORE_URL}/api/v1/fleet/agents/{sim0_id}/runtime", st, ms, resp_body=rt_view)

        raw_yaml_1 = SAMPLE_CONFIG.read_text(encoding="utf-8")
        st, _, val_ok, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/revisions/validate", {"raw_yaml": raw_yaml_1}, auth_headers())
        assert st == 200 and val_ok["data"]["valid"] is True
        rec.add("b2_validate_config", "POST", f"{CORE_URL}/api/v1/fleet/revisions/validate", st, ms, req_body={"raw_yaml": raw_yaml_1}, resp_body=val_ok)

        rev1_req = {"raw_yaml": raw_yaml_1, "description": f"e2e-v2-rev1-{run_tag}"}
        st, _, rev1, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/revisions", rev1_req, auth_headers())
        assert st == 201
        rev1_id = rev1["data"]["revision_id"]
        rec.add("b3_create_revision_1", "POST", f"{CORE_URL}/api/v1/fleet/revisions", st, ms, req_body=rev1_req, resp_body=rev1)

        raw_yaml_2 = raw_yaml_1.replace("collection_interval: 15s", "collection_interval: 30s")
        st, _, rev2, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/revisions", {"raw_yaml": raw_yaml_2, "description": f"e2e-v2-rev2-{run_tag}"}, auth_headers())
        assert st == 201
        rev2_id = rev2["data"]["revision_id"]

        # Batch 1 (P1+P2+P3): Stack templates metadata, instantiate-bundle, and referenced_env_vars
        st, _, tpl_list, ms = http_json("GET", f"{CORE_URL}/api/v1/fleet/templates?limit=50", headers=auth_headers())
        assert st == 200, f"List templates failed ({st}): {tpl_list}"
        tpl_by_id = {t["template_id"]: t for t in tpl_list.get("data", [])}
        assert tpl_by_id.get("redis-metrics-otlp", {}).get("stack") == "redis"
        assert tpl_by_id.get("redis-metrics-otlp", {}).get("signal") == "metrics"
        assert tpl_by_id.get("redis-logs-otlp", {}).get("stack") == "redis"
        assert tpl_by_id.get("redis-logs-otlp", {}).get("signal") == "logs"
        rec.add("b3a_templates_stack_metadata", "GET", f"{CORE_URL}/api/v1/fleet/templates?limit=50", st, ms, resp_body={"count": len(tpl_by_id)})

        bundle_req = {
            "items": [
                {"template_id": "redis-metrics-otlp", "params": {}},
                {"template_id": "redis-logs-otlp", "params": {}},
            ]
        }
        st, _, bundle_res, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/templates/instantiate-bundle", bundle_req, auth_headers())
        assert st == 200, f"Instantiate bundle failed ({st}): {bundle_res}"
        assert bundle_res["data"]["referenced_env_vars"] == ["REDIS_PASSWORD"], f"Unexpected bundle env vars: {bundle_res}"
        rec.add("b3b_instantiate_bundle", "POST", f"{CORE_URL}/api/v1/fleet/templates/instantiate-bundle", st, ms, req_body=bundle_req, resp_body=bundle_res)

        st, _, dry_comp, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/composer/compile", {"composer_json": bundle_res["data"]["draft_json"], "dry_run": True}, auth_headers())
        assert st == 200 and dry_comp["data"]["valid"] is True and dry_comp["data"]["referenced_env_vars"] == ["REDIS_PASSWORD"], f"Unexpected dry compose: {st} {dry_comp}"
        rec.add("b3c_compose_bundle_dry_run", "POST", f"{CORE_URL}/api/v1/fleet/composer/compile", st, ms, resp_body=dry_comp)

        st, _, saved_comp, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/composer/compile", {"composer_json": bundle_res["data"]["draft_json"], "dry_run": False, "description": f"redis-bundle-{run_tag}"}, auth_headers())
        assert st == 201 and saved_comp["data"]["referenced_env_vars"] == ["REDIS_PASSWORD"], f"Unexpected saved compose: {st} {saved_comp}"
        comp_rev_id = saved_comp["data"]["revision_id"]
        rec.add("b3d_compose_bundle_persist", "POST", f"{CORE_URL}/api/v1/fleet/composer/compile", st, ms, resp_body=saved_comp)

        st, _, get_comp_rev, ms = http_json("GET", f"{CORE_URL}/api/v1/fleet/revisions/{comp_rev_id}", headers=auth_headers())
        assert st == 200 and get_comp_rev["data"]["referenced_env_vars"] == ["REDIS_PASSWORD"], f"Unexpected revision env vars: {st} {get_comp_rev}"
        rec.add("b3e_get_bundle_revision", "GET", f"{CORE_URL}/api/v1/fleet/revisions/{comp_rev_id}", st, ms, resp_body=get_comp_rev)

        # Single Assign sim0 (MANUAL) -> CONVERGED
        st, _, assign_resp, ms = http_json("PUT", f"{CORE_URL}/api/v1/fleet/agents/{sim0_id}/assignment", {"revision_id": rev1_id}, auth_headers({"Idempotency-Key": str(uuid.uuid4())}))
        assert st == 202
        rec.add("b4_assign_manual", "PUT", f"{CORE_URL}/api/v1/fleet/agents/{sim0_id}/assignment", st, ms, req_body={"revision_id": rev1_id}, resp_body=assign_resp)

        def wait_assign(aid: str, expected_managed_by: str, expected_rev: str):
            def _fn():
                s, _, b, m = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents/{aid}/assignment", headers=auth_headers())
                if s != 200:
                    return False, None
                d = b.get("data", {})
                if d.get("state") == "CONVERGED" and d.get("managed_by") == expected_managed_by and d.get("desired_revision_id") == expected_rev:
                    return True, (s, b, m)
                return False, d
            return poll_until(f"{aid} {expected_managed_by} CONVERGED", 25.0, 0.5, _fn)

        st, assign_view, ms = wait_assign(sim0_id, "MANUAL", rev1_id)
        rec.add("b5_assignment_converged", "GET", f"{CORE_URL}/api/v1/fleet/agents/{sim0_id}/assignment", st, ms, resp_body=assign_view)

        # Bulk Deployment targeting [sim0, sim1] (sim2 untouched)
        dep_idem_key = str(uuid.uuid4())
        dep_req = {"revision_id": rev2_id, "target_agent_ids": [sim0_id, sim1_id], "force_override": False}
        st, _, dep_create, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/deployments", dep_req, auth_headers({"Idempotency-Key": dep_idem_key}))
        assert st == 202
        dep_id = dep_create["data"]["deployment_id"]
        rec.add("b6_create_deployment", "POST", f"{CORE_URL}/api/v1/fleet/deployments", st, ms, req_body=dep_req, resp_body=dep_create)

        # Case 7 (Part B): Idempotency-Key Conflict on Deployment (409)
        dep_conflict_req = {"revision_id": rev1_id, "target_agent_ids": [sim0_id, sim1_id], "force_override": False}
        st, _, dep_conflict, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/deployments", dep_conflict_req, auth_headers({"Idempotency-Key": dep_idem_key}))
        assert st == 409, f"Expected 409 on deployment idempotency conflict, got {st}: {dep_conflict}"
        rec.add("n4b_case7_idem_deployment_conflict_409", "POST", f"{CORE_URL}/api/v1/fleet/deployments", st, ms, req_body=dep_conflict_req, resp_body=dep_conflict)

        def check_deployment_done():
            s, _, b, m = http_json("GET", f"{CORE_URL}/api/v1/fleet/deployments/{dep_id}", headers=auth_headers())
            if s != 200:
                return False, None
            targets = {t["agent_id"]: t for t in b.get("data", {}).get("targets", [])}
            t0, t1 = targets.get(sim0_id, {}), targets.get(sim1_id, {})
            if t0.get("state") == "SKIPPED" and t1.get("state") == "DISPATCHED" and t1.get("assignment_state") == "CONVERGED":
                return True, (s, b, m)
            return False, targets

        st, dep_view, ms = poll_until("bulk deployment SKIPPED + DISPATCHED/CONVERGED", 25.0, 0.5, check_deployment_done)
        rec.add("b7_deployment_status", "GET", f"{CORE_URL}/api/v1/fleet/deployments/{dep_id}", st, ms, resp_body=dep_view)

        # Case 5: Policy & Manual Lock (sim2 UNASSIGNED -> POLICY -> MANUAL -> release manual-lock -> POLICY)
        pol_req = {
            "name": f"e2e-v2-policy-{run_tag}",
            "selector": {"sim": "true", "env": "prod"},
            "desired_revision_id": rev1_id,
            "enabled": True,
        }
        st, _, pol_resp, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/policies", pol_req, auth_headers({"Idempotency-Key": str(uuid.uuid4())}))
        assert st == 201, f"Create policy failed ({st}): {pol_resp}"
        pol_id = pol_resp["data"]["policy_id"]
        created_policies.append(pol_id)
        rec.add("n7a_case5_create_policy", "POST", f"{CORE_URL}/api/v1/fleet/policies", st, ms, req_body=pol_req, resp_body=pol_resp)

        st, sim2_pol_view, ms = wait_assign(sim2_id, "POLICY", rev1_id)
        rec.add("n7b_case5_sim2_policy_converged", "GET", f"{CORE_URL}/api/v1/fleet/agents/{sim2_id}/assignment", st, ms, resp_body=sim2_pol_view)

        st, _, sim2_man_resp, ms = http_json("PUT", f"{CORE_URL}/api/v1/fleet/agents/{sim2_id}/assignment", {"revision_id": rev2_id}, auth_headers({"Idempotency-Key": str(uuid.uuid4())}))
        assert st == 202
        rec.add("n7c_case5_sim2_lock_manual", "PUT", f"{CORE_URL}/api/v1/fleet/agents/{sim2_id}/assignment", st, ms, req_body={"revision_id": rev2_id}, resp_body=sim2_man_resp)
        wait_assign(sim2_id, "MANUAL", rev2_id)

        st, _, unlock_resp, ms = http_json("DELETE", f"{CORE_URL}/api/v1/fleet/agents/{sim2_id}/assignment/manual-lock", headers=auth_headers())
        assert st == 200 and unlock_resp["data"]["managed_by"] == "POLICY", f"Manual lock release failed: {st} {unlock_resp}"
        rec.add("n7d_case5_release_manual_lock", "DELETE", f"{CORE_URL}/api/v1/fleet/agents/{sim2_id}/assignment/manual-lock", st, ms, resp_body=unlock_resp)

        st, sim2_reclaimed_view, ms = wait_assign(sim2_id, "POLICY", rev1_id)
        rec.add("n7e_case5_policy_reclaimed", "GET", f"{CORE_URL}/api/v1/fleet/agents/{sim2_id}/assignment", st, ms, resp_body=sim2_reclaimed_view)

        # Collector Restart on sim1 -> Poll /fleet/operations/:operationId
        st, hdrs, rst_resp, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/agents/{sim1_id}/restart", {}, auth_headers({"Idempotency-Key": str(uuid.uuid4())}))
        assert st == 202
        op_id = rst_resp["data"]["operation_id"]
        rec.add("b8_collector_restart", "POST", f"{CORE_URL}/api/v1/fleet/agents/{sim1_id}/restart", st, ms, req_body={}, resp_body=rst_resp, resp_headers={"location": hdrs.get("location", "")})

        def check_restart_healthy():
            s, _, b, m = http_json("GET", f"{CORE_URL}/api/v1/fleet/operations/{op_id}", headers=auth_headers())
            if s != 200:
                return False, None
            d = b.get("data", {})
            if d.get("type") == "COLLECTOR_RESTART" and d.get("status") == "VERIFIED_HEALTHY":
                return True, (s, b, m)
            return False, d

        st, op_view, ms = poll_until("COLLECTOR_RESTART VERIFIED_HEALTHY", 25.0, 0.5, check_restart_healthy)
        rec.add("b9_poll_operation", "GET", f"{CORE_URL}/api/v1/fleet/operations/{op_id}", st, ms, resp_body=op_view)

        # =====================================================================
        # Case 8: New V2 Summary Invariants (live agents + revoked agents present)
        # =====================================================================
        st, _, summary_v2, ms = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents/summary", headers=auth_headers())
        assert st == 200, f"Get V2 summary failed ({st}): {summary_v2}"
        assert_summary_v2_invariants(summary_v2)
        rec.add("n8_case8_summary_v2_invariants", "GET", f"{CORE_URL}/api/v1/fleet/agents/summary", st, ms, resp_body=summary_v2)

        # FLOW (c): Unlink sim1 (204) -> NATS fleet.agent.revoked -> REVOKED in Fleet
        st, _, ul_body, ms = http_json("POST", f"{CORE_URL}/api/v1/fleet/asset-associations/{sim1_assoc}/unlink", headers=auth_headers())
        assert st == 204 and ul_body is None
        cleanup_assocs.remove(sim1_assoc)
        rec.add("c1_unlink_204", "POST", f"{CORE_URL}/api/v1/fleet/asset-associations/{sim1_assoc}/unlink", st, ms)

        def check_sim1_revoked():
            s, _, b, m = http_json("GET", f"{CORE_URL}/api/v1/fleet/agents/{sim1_id}", headers=auth_headers())
            if s != 200:
                return False, None
            d = b.get("data", {})
            if d.get("trust_status") == "REVOKED" and (d.get("asset_association") or {}).get("association_status") == "REVOKED":
                return True, (s, b, m)
            return False, d

        st, revoked_view, ms = poll_until("sim1 REVOKED", 20.0, 0.5, check_sim1_revoked)
        rec.add("c2_verify_revoked_agent", "GET", f"{CORE_URL}/api/v1/fleet/agents/{sim1_id}", st, ms, resp_body=revoked_view)

        nats_after = nats_stream_counts()
        rec.add("c3_nats_after", "GET", f"{NATS_MONITOR_URL}/jsz?streams=true", 200, 0.0, resp_body=nats_after)

        LOG_PATH.write_text(json.dumps({"status": "PASS", "steps": rec.steps}, indent=2), encoding="utf-8")
        print("\n=== ALL HAPPY + 8 NEGATIVE/RACE E2E CASES PASSED ===")
        print(f"NATS before={nats_before} after={nats_after}")
        print(f"Log saved: {LOG_PATH}")
        return 0
    except Exception as exc:
        LOG_PATH.write_text(json.dumps({"status": "FAIL", "error": str(exc), "steps": rec.steps}, indent=2), encoding="utf-8")
        print(f"\n[FAIL] {exc}", file=sys.stderr)
        return 1
    finally:
        if token:
            for pid in created_policies:
                http_json("DELETE", f"{CORE_URL}/api/v1/fleet/policies/{pid}", headers=auth_headers())
            for aid in cleanup_assocs:
                http_json("POST", f"{CORE_URL}/api/v1/fleet/asset-associations/{aid}/unlink", headers=auth_headers())
        if sim_proc is not None and sim_proc.poll() is None:
            sim_proc.terminate()
            try:
                sim_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                sim_proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())
