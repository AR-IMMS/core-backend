export interface SchedulingDispatchGraphNodeV1 {
  readonly ref: string;
  readonly kind: string;
  readonly name: string;
  readonly status: string;
  readonly asset_type: string | null;
}

export interface SchedulingDispatchGraphEdgeV1 {
  readonly src_ref: string;
  readonly dst_ref: string;
  readonly kind:
    'contains' | 'runs_on' | 'depends_on' | 'powered_by' | 'cooled_by';
}

export interface SchedulingDispatchFreezeV1 {
  readonly freeze_id: string;
  readonly resolved_asset_refs: readonly string[];
  readonly starts_at_utc: string;
  readonly ends_at_utc: string;
}

export interface SchedulingDispatchWindowV1 {
  readonly window_id: string;
  readonly resolved_asset_refs: readonly string[];
  readonly starts_at_utc: string;
  readonly ends_at_utc: string;
  readonly status: 'SCHEDULED' | 'ACTIVE';
}

export interface SchedulingDispatchPolicyV1 {
  readonly preferred_hours: readonly {
    readonly day_of_week: number;
    readonly start_hhmm: string;
    readonly end_hhmm: string;
  }[];
  readonly max_concurrent_windows_per_rack: number;
}

export interface SchedulingProposalDispatchV1 {
  readonly schema_version: '1.0';
  readonly event_time_utc: string;
  readonly request_id: string;
  readonly trace_id: string | null;
  readonly callback_url: string;
  readonly dc_timezone: string;
  readonly proposal_id: string;
  readonly trigger_source: 'ON_DEMAND' | 'PROACTIVE_SCAN' | 'PM_CONFLICT';
  readonly urgency: 'ROUTINE' | 'URGENT';
  readonly target_asset_refs: readonly string[];
  readonly duration_minutes: number;
  readonly search_from_utc: string;
  readonly search_to_utc: string;
  readonly policy: SchedulingDispatchPolicyV1;
  readonly graph_snapshot: {
    readonly graph_version: string;
    readonly nodes: readonly SchedulingDispatchGraphNodeV1[];
    readonly edges: readonly SchedulingDispatchGraphEdgeV1[];
  };
  readonly active_change_freezes: readonly SchedulingDispatchFreezeV1[];
  readonly existing_windows: readonly SchedulingDispatchWindowV1[];
  readonly incident_id: string | null;
  readonly ticket_id: number | null;
  readonly pm_occurrence_id: string | null;
}

export interface SchedulingScanRecurringAlertV1 {
  readonly alert_id: string;
  readonly asset_ref: string | null;
  readonly rack_id: string | null;
  readonly room_id: string | null;
  readonly rule_uid: string;
  readonly severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  readonly occurrence_count: number;
  readonly last_seen_at_utc: string;
}

export interface SchedulingScanUpcomingOccurrenceV1 {
  readonly occurrence_id: string;
  readonly schedule_id: string;
  readonly title: string;
  readonly resolved_asset_refs: readonly string[];
  readonly scheduled_start_at_utc: string;
  readonly scheduled_end_at_utc: string;
  readonly status: string;
}

export interface SchedulingScanDispatchV1 {
  readonly schema_version: '1.0';
  readonly event_time_utc: string;
  readonly request_id: string;
  readonly trace_id: string | null;
  readonly callback_url: string;
  readonly dc_timezone: string;
  readonly scan_id: string;
  readonly lookback_days: number;
  readonly horizon_days: number;
  readonly search_from_utc: string;
  readonly search_to_utc: string;
  readonly policy: SchedulingDispatchPolicyV1;
  readonly graph_snapshot: {
    readonly graph_version: string;
    readonly nodes: readonly SchedulingDispatchGraphNodeV1[];
    readonly edges: readonly SchedulingDispatchGraphEdgeV1[];
  };
  readonly active_change_freezes: readonly SchedulingDispatchFreezeV1[];
  readonly existing_windows: readonly SchedulingDispatchWindowV1[];
  readonly recurring_alerts: readonly SchedulingScanRecurringAlertV1[];
  readonly upcoming_occurrences: readonly SchedulingScanUpcomingOccurrenceV1[];
}
