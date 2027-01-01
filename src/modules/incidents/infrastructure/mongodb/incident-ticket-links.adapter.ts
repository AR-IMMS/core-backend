import { Inject, Injectable, Optional } from '@nestjs/common';
import { INCIDENT_STORE } from '../../application/incident-store.token';
import type { IncidentStorePort } from '../../application/incident-store.port';
import { IncidentLifecycleUseCases } from '../../application/incident-lifecycle.use-cases';
import type { IncidentTicketLinksPort } from '../../contracts/v1/incident-ticket-links.contract';

@Injectable()
export class IncidentTicketLinksAdapter implements IncidentTicketLinksPort {
  constructor(
    @Inject(INCIDENT_STORE) private readonly store: IncidentStorePort,
    @Optional()
    @Inject(IncidentLifecycleUseCases)
    private readonly lifecycle?: IncidentLifecycleUseCases,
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

  async linkedIncidentSummary(_actor: string, incidentId: string) {
    const incident = await this.store.findById(incidentId);
    if (
      !incident ||
      incident.status === 'CANDIDATE' ||
      incident.status === 'DISMISSED'
    )
      return null;
    const { title, severity, status } = incident;
    return { id: incident.incidentId, title, severity, status };
  }

  async linkedIncidentVisible(
    _actor: string,
    incidentId: string,
  ): Promise<boolean> {
    return (await this.linkedIncidentSummary(_actor, incidentId)) !== null;
  }

  async attachTicket(
    incidentId: string,
    ticketId: number,
    actor: { readonly type: string; readonly id: string },
  ): Promise<void> {
    if (!this.lifecycle) {
      return;
    }
    await this.lifecycle.attachTicket(incidentId, ticketId, actor);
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
