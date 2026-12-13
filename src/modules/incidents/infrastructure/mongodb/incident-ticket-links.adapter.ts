import { Inject, Injectable } from '@nestjs/common';
import { INCIDENT_STORE } from '../../application/incident-store.token';
import type { IncidentStorePort } from '../../application/incident-store.port';

@Injectable()
export class IncidentTicketLinksAdapter {
  constructor(
    @Inject(INCIDENT_STORE) private readonly store: IncidentStorePort,
  ) {}

  async confirmedIncident(
    _actor: string,
    incidentId: string,
  ): Promise<boolean> {
    const incident = await this.store.findById(incidentId);
    if (!incident) {
      return false;
    }
    return (
      incident.status === 'OPEN' ||
      incident.status === 'INVESTIGATING' ||
      incident.status === 'REMEDIATING'
    );
  }

  async reviewedDraft(
    _actor: string,
    draftId: string,
    revision: string,
  ): Promise<{
    readonly incidentId: string;
    readonly title: string;
    readonly description: string;
    readonly assetIds: readonly string[];
  } | null> {
    const draft = await this.store.findTicketDraft(draftId, revision);
    if (!draft) {
      return null;
    }
    return {
      incidentId: draft.incidentId,
      title: draft.title,
      description: draft.description,
      assetIds: draft.assetIds,
    };
  }
}
