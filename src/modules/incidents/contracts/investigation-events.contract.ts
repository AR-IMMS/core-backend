import {
  businessFactVersion,
  type BusinessFactEnvelope,
} from '@platform/events';

export const INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE =
  'incidents.investigation.requested';
export const INCIDENT_INVESTIGATION_REQUESTED_EVENT_VERSION =
  businessFactVersion(1);

export interface IncidentInvestigationRequestedPayload {
  readonly incident_id: string;
  readonly investigation_id: string;
}

export type IncidentInvestigationRequestedFact = BusinessFactEnvelope<
  IncidentInvestigationRequestedPayload,
  typeof INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
  typeof INCIDENT_INVESTIGATION_REQUESTED_EVENT_VERSION
>;
