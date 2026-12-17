export const FLEET_EVENTS_STREAM = 'FLEET_EVENTS';

export const FLEET_SUBJECT_ENROLLMENT_COMPLETED = 'fleet.enrollment.completed';
export const FLEET_SUBJECT_AGENT_REVOKED = 'fleet.agent.revoked';
export const FLEET_SUBJECT_AUDIT_WILD = 'fleet.audit.>';

export const FLEET_EVENTS_SUBJECTS = [
  FLEET_SUBJECT_ENROLLMENT_COMPLETED,
  FLEET_SUBJECT_AGENT_REVOKED,
  FLEET_SUBJECT_AUDIT_WILD,
] as const;

export const FLEET_EVENTS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const FLEET_EVENTS_MAX_BYTES = 256 * 1024 * 1024;
export const FLEET_EVENTS_DUPLICATE_WINDOW_MS = 2 * 60 * 1000;
