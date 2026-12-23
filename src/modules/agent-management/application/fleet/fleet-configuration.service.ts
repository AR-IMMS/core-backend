import {
  FLEET_AUDIT_ACTIONS,
  FLEET_AUDIT_REVISION_ID_FIELD,
} from '../../contracts';
import type {
  ComposeRevisionResult,
  CreateRevisionResult,
  FleetConfigurationPort,
  InstantiateTemplateResult,
  ListCatalogComponentsResult,
  ListRevisionsResult,
  ListTemplatesResult,
  RevisionView,
  TemplateBundleItemInput,
  ValidateConfigResult,
} from '../ports/fleet/fleet-configuration.port';
import type { FleetActorContext } from '../ports/fleet/fleet.types';
import type { FleetAuditEmitter } from './fleet-audit-emitter';

export class FleetConfigurationService {
  constructor(
    private readonly port: FleetConfigurationPort,
    private readonly audit: FleetAuditEmitter,
  ) {}

  async createRevision(
    input: {
      readonly rawYaml: string;
      readonly name?: string;
      readonly description?: string;
    },
    actor: FleetActorContext,
  ): Promise<CreateRevisionResult> {
    const result = await this.port.createRevision(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.REVISION_CREATED,
      resourceType: 'fleet.revision',
      resourceId: result.revision.revision_id,
      changes: [
        {
          field: FLEET_AUDIT_REVISION_ID_FIELD,
          after: result.revision.revision_id,
        },
        { field: 'sha256', after: result.revision.sha256 },
        { field: 'source', after: result.revision.source },
        {
          field: 'component_types',
          after: result.revision.required_components.map(
            (c) => `${c.kind}/${c.type}`,
          ),
        },
      ],
    });
    return result;
  }

  getRevision(
    revisionId: string,
    actor: FleetActorContext,
  ): Promise<RevisionView> {
    return this.port.getRevision(revisionId, actor);
  }

  listRevisions(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly source?: 'RAW_YAML' | 'COMPOSER';
    },
    actor: FleetActorContext,
  ): Promise<ListRevisionsResult> {
    return this.port.listRevisions(query, actor);
  }

  validateConfig(
    rawYaml: string,
    actor: FleetActorContext,
  ): Promise<ValidateConfigResult> {
    return this.port.validateConfig(rawYaml, actor);
  }

  listCatalogComponents(
    kind: string | undefined,
    actor: FleetActorContext,
  ): Promise<ListCatalogComponentsResult> {
    return this.port.listCatalogComponents(kind, actor);
  }

  listTemplates(
    query: { readonly cursor?: string; readonly limit?: number },
    actor: FleetActorContext,
  ): Promise<ListTemplatesResult> {
    return this.port.listTemplates(query, actor);
  }

  instantiateTemplate(
    input: {
      readonly templateId: string;
      readonly paramsJson: string;
      readonly inheritLive?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<InstantiateTemplateResult> {
    return this.port.instantiateTemplate(input, actor);
  }

  instantiateTemplateBundle(
    input: {
      readonly items: readonly TemplateBundleItemInput[];
      readonly inheritLive?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<InstantiateTemplateResult> {
    return this.port.instantiateTemplateBundle(input, actor);
  }

  async composeRevision(
    input: {
      readonly composerJson: string;
      readonly dryRun: boolean;
      readonly name?: string;
      readonly description?: string;
    },
    actor: FleetActorContext,
  ): Promise<ComposeRevisionResult> {
    const result = await this.port.composeRevision(input, actor);
    if (!input.dryRun && result.revision) {
      await this.audit.emit({
        actor,
        action: FLEET_AUDIT_ACTIONS.REVISION_COMPOSED,
        resourceType: 'fleet.revision',
        resourceId: result.revision.revision_id,
        changes: [
          {
            field: FLEET_AUDIT_REVISION_ID_FIELD,
            after: result.revision.revision_id,
          },
          { field: 'sha256', after: result.revision.sha256 },
          { field: 'source', after: result.revision.source },
          {
            field: 'component_types',
            after: result.revision.required_components.map(
              (c) => `${c.kind}/${c.type}`,
            ),
          },
        ],
      });
    }
    return result;
  }
}
