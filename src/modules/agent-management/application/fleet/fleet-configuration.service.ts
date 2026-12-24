import {
  FLEET_AUDIT_ACTIONS,
  FLEET_AUDIT_REVISION_ID_FIELD,
} from '../../contracts';
import type {
  ComposeRevisionResult,
  ConfigurationDetailView,
  ConfigurationPlatformView,
  ConfigurationSummaryView,
  CreateConfigurationRevisionResult,
  CreateRevisionResult,
  FleetConfigurationPort,
  InstantiateTemplateResult,
  ListCatalogComponentsResult,
  ListConfigurationRevisionsResult,
  ListConfigurationsResult,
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

  async createConfiguration(
    input: {
      readonly name: string;
      readonly description?: string;
      readonly platform: ConfigurationPlatformView;
      readonly changeNote?: string;
      readonly rawYaml?: string;
      readonly composerJson?: string;
    },
    actor: FleetActorContext,
  ): Promise<ConfigurationDetailView> {
    const detail = await this.port.createConfiguration(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.CONFIGURATION_CREATED,
      resourceType: 'fleet.configuration',
      resourceId: detail.config_id,
      changes: [
        { field: 'config_id', after: detail.config_id },
        { field: 'name', after: detail.name },
        { field: 'platform', after: detail.platform },
        {
          field: FLEET_AUDIT_REVISION_ID_FIELD,
          after: detail.latest_revision.revision_id,
        },
        { field: 'version', after: detail.latest_revision.version },
      ],
    });
    return detail;
  }

  listConfigurations(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly platform?: ConfigurationPlatformView;
      readonly source?: 'RAW_YAML' | 'COMPOSER';
      readonly search?: string;
    },
    actor: FleetActorContext,
  ): Promise<ListConfigurationsResult> {
    return this.port.listConfigurations(query, actor);
  }

  getConfiguration(
    configId: string,
    actor: FleetActorContext,
  ): Promise<ConfigurationDetailView> {
    return this.port.getConfiguration(configId, actor);
  }

  async updateConfiguration(
    input: {
      readonly configId: string;
      readonly name?: string;
      readonly description?: string | null;
    },
    actor: FleetActorContext,
  ): Promise<ConfigurationSummaryView> {
    const updated = await this.port.updateConfiguration(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.CONFIGURATION_UPDATED,
      resourceType: 'fleet.configuration',
      resourceId: updated.config_id,
      changes: [
        { field: 'config_id', after: updated.config_id },
        { field: 'name', after: updated.name },
        { field: 'description', after: updated.description },
      ],
    });
    return updated;
  }

  listConfigurationRevisions(
    query: {
      readonly configId: string;
      readonly cursor?: string;
      readonly limit?: number;
    },
    actor: FleetActorContext,
  ): Promise<ListConfigurationRevisionsResult> {
    return this.port.listConfigurationRevisions(query, actor);
  }

  async createConfigurationRevision(
    input: {
      readonly configId: string;
      readonly rawYaml?: string;
      readonly composerJson?: string;
      readonly changeNote?: string;
    },
    actor: FleetActorContext,
  ): Promise<CreateConfigurationRevisionResult> {
    const res = await this.port.createConfigurationRevision(input, actor);
    await this.audit.emit({
      actor,
      action:
        res.revision.source === 'COMPOSER'
          ? FLEET_AUDIT_ACTIONS.REVISION_COMPOSED
          : FLEET_AUDIT_ACTIONS.REVISION_CREATED,
      resourceType: 'fleet.revision',
      resourceId: res.revision.revision_id,
      changes: [
        { field: 'config_id', after: res.revision.config_id },
        {
          field: FLEET_AUDIT_REVISION_ID_FIELD,
          after: res.revision.revision_id,
        },
        { field: 'version', after: res.revision.version },
        { field: 'sha256', after: res.revision.sha256 },
        { field: 'source', after: res.revision.source },
      ],
    });
    return res;
  }
}
