export const SRE_AGENT_DISPATCH_PORT = Symbol('SRE_AGENT_DISPATCH_PORT');

/** Telemetry join labels attached to each Asset Graph node for LGTM queries. */
export interface InvestigationTelemetryHints {
  readonly node_id?: string;
  readonly service_name?: string;
  readonly host_name?: string;
  readonly container_name?: string;
}

export interface InvestigationContextAsset {
  readonly asset_ref: string;
  readonly asset_id?: string;
  readonly type_code: string | null;
  readonly name: string;
  readonly telemetry?: InvestigationTelemetryHints;
}

export interface InvestigationContextEdge {
  readonly edge_id: string;
  readonly src_asset_ref: string;
  readonly dst_asset_ref: string;
  readonly kind: string;
}

export interface InvestigationContextAlert {
  readonly alert_id: string;
  readonly fingerprint: string;
  readonly rule_uid: string;
  readonly signal_class: string;
  readonly asset_ref: string | null;
  readonly link_status: string;
  readonly severity: string;
  readonly status: string;
  readonly starts_at: string;
  readonly last_seen_at: string;
  readonly labels: Readonly<Record<string, string>>;
}

export interface InvestigationContextPayload {
  readonly investigation_id: string;
  readonly incident_id: string;
  readonly title: string;
  readonly severity: string;
  readonly status: string;
  readonly root_asset_ref: string | null;
  readonly asset_refs: readonly string[];
  readonly blast_radius_asset_refs: readonly string[];
  readonly graph_version: string | null;
  readonly assets: readonly InvestigationContextAsset[];
  readonly edges: readonly InvestigationContextEdge[];
  readonly alerts: readonly InvestigationContextAlert[];
  readonly window: {
    readonly start: string;
    readonly end: string;
  };
  readonly callback_url?: string;
}

export class SreAgentDispatchTerminalError extends Error {
  constructor(
    message: string,
    readonly failureCode = 'DISPATCH_REJECTED',
  ) {
    super(message);
    this.name = 'SreAgentDispatchTerminalError';
  }
}

export interface SreAgentDispatchPort {
  dispatch(context: InvestigationContextPayload): Promise<void>;
}
