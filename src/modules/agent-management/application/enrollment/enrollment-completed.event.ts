/** Immutable technical enrollment fact; no authentication secrets. */
export interface EnrollmentCompletedEvent {
  readonly event_id: string;
  readonly event_type: 'fleet.enrollment.completed';
  readonly schema_version: 2;
  readonly occurred_at: string;
  readonly data: {
    readonly operation_id?: string;
    readonly invitation_id: string;
    readonly installation_id: string;
    readonly node_id: string;
    readonly fleet_binding_id: string;
  };
}
