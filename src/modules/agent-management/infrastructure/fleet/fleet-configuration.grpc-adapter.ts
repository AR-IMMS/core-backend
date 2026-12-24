import type { OnModuleDestroy } from '@nestjs/common';
import {
  ConfigurationServiceClient,
  RevisionSource,
  type ComponentRef,
  type ComposeRevisionResponse,
  type ConfigurationDetail,
  type ConfigurationRevision,
  type ConfigurationRevisionSummary,
  type ConfigurationSummary,
  type CreateConfigurationResponse,
  type CreateConfigurationRevisionResponse,
  type CreateRevisionResponse,
  type GetConfigurationResponse,
  type GetRevisionResponse,
  type InstantiateTemplateBundleResponse,
  type InstantiateTemplateResponse,
  type ListCatalogComponentsResponse,
  type ListConfigurationRevisionsResponse,
  type ListConfigurationsResponse,
  type ListRevisionsResponse,
  type ListTemplatesResponse,
  type Revision,
  type RevisionSummary,
  type UpdateConfigurationResponse,
  type ValidateConfigResponse,
} from '@/generated-fleet/fleet/v1/configuration';
import type {
  ComponentRefView,
  ComposeRevisionResult,
  ConfigurationDetailView,
  ConfigurationPlatformView,
  ConfigurationRevisionDetailView,
  ConfigurationRevisionSummaryView,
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
  RevisionSourceView,
  RevisionView,
  TemplateBundleItemInput,
  ValidateConfigResult,
} from '../../application/ports/fleet/fleet-configuration.port';
import { FleetProtocolError } from '../../application/ports/fleet/fleet-errors';
import type { FleetActorContext } from '../../application/ports/fleet/fleet.types';
import { FleetGrpcClient } from './fleet-grpc-client';

export class FleetConfigurationGrpcAdapter
  implements FleetConfigurationPort, OnModuleDestroy
{
  private readonly stub: ConfigurationServiceClient | null;

  constructor(
    private readonly client: FleetGrpcClient,
    stub?: ConfigurationServiceClient,
  ) {
    this.stub =
      stub ??
      client.createServiceClient(
        (target, creds, opts) =>
          new ConfigurationServiceClient(target, creds, opts),
      );
  }

  onModuleDestroy(): void {
    this.stub?.close();
  }

  async createRevision(
    input: {
      readonly rawYaml: string;
      readonly name?: string;
      readonly description?: string;
    },
    actor: FleetActorContext,
  ): Promise<CreateRevisionResult> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      CreateRevisionResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.createRevision(
          {
            rawYaml: input.rawYaml,
            name: input.name ?? '',
            description: input.description ?? '',
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: false, retryable: false },
    );
    return {
      revision: mapRevision(res.revision),
      deduplicated: res.deduplicated,
    };
  }

  async getRevision(
    revisionId: string,
    actor: FleetActorContext,
  ): Promise<RevisionView> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      GetRevisionResponse
    >(
      this.stub,
      (stub, md, opts, cb) => stub.getRevision({ revisionId }, md, opts, cb),
      { actor, readOnly: true, retryable: true },
    );
    return mapRevision(res.revision);
  }

  async listRevisions(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly source?: 'RAW_YAML' | 'COMPOSER';
    },
    actor: FleetActorContext,
  ): Promise<ListRevisionsResult> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      ListRevisionsResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.listRevisions(
          {
            cursor: query.cursor ?? '',
            limit: query.limit ?? 20,
            source:
              query.source === 'RAW_YAML'
                ? RevisionSource.REVISION_SOURCE_RAW_YAML
                : query.source === 'COMPOSER'
                  ? RevisionSource.REVISION_SOURCE_COMPOSER
                  : RevisionSource.REVISION_SOURCE_UNSPECIFIED,
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: true, retryable: true },
    );
    return {
      items: res.items.map(mapRevisionSummary),
      next_cursor: res.nextCursor || null,
    };
  }

  async validateConfig(
    rawYaml: string,
    actor: FleetActorContext,
  ): Promise<ValidateConfigResult> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      ValidateConfigResponse
    >(
      this.stub,
      (stub, md, opts, cb) => stub.validateConfig({ rawYaml }, md, opts, cb),
      { actor, readOnly: true, retryable: false },
    );
    return {
      valid: res.valid,
      required_components: res.requiredComponents.map(mapComponentRef),
      referenced_env_vars: [...(res.referencedEnvVars ?? [])],
      diagnostics: [...res.diagnostics],
    };
  }

  async listCatalogComponents(
    kind: string | undefined,
    actor: FleetActorContext,
  ): Promise<ListCatalogComponentsResult> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      ListCatalogComponentsResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.listCatalogComponents({ kind: kind ?? '' }, md, opts, cb),
      { actor, readOnly: true, retryable: true },
    );
    return {
      catalog_version: res.catalogVersion,
      items: res.items.map((item) => ({
        kind: item.kind,
        type: item.type,
        display_name: item.displayName,
        description: item.description,
        supported_signals: [...item.supportedSignals],
        json_schema: safeParseJson(item.jsonSchema, {}),
        supervisor_managed: item.supervisorManaged,
        platforms: [...(item.platforms ?? [])],
      })),
    };
  }

  async listTemplates(
    query: { readonly cursor?: string; readonly limit?: number },
    actor: FleetActorContext,
  ): Promise<ListTemplatesResult> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      ListTemplatesResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.listTemplates(
          { cursor: query.cursor ?? '', limit: query.limit ?? 20 },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: true, retryable: true },
    );
    return {
      items: res.items.map((tpl) => ({
        template_id: tpl.templateId,
        name: tpl.name,
        description: tpl.description,
        params_schema: safeParseJson(tpl.paramsSchemaJson, {}),
        required_components: tpl.requiredComponents.map(mapComponentRef),
        ...(tpl.stack ? { stack: tpl.stack } : {}),
        ...(tpl.signal ? { signal: tpl.signal } : {}),
        platforms: [...(tpl.platforms ?? [])],
      })),
      next_cursor: res.nextCursor || null,
    };
  }

  async instantiateTemplate(
    input: {
      readonly templateId: string;
      readonly paramsJson: string;
      readonly inheritLive?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<InstantiateTemplateResult> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      InstantiateTemplateResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.instantiateTemplate(
          {
            templateId: input.templateId,
            paramsJson: input.paramsJson,
            inheritLive: input.inheritLive ?? false,
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: false, retryable: false },
    );
    return {
      draft_json: safeParseJson(res.draftJson, {}),
      raw_yaml_preview: res.rawYamlPreview,
      required_components: res.requiredComponents.map(mapComponentRef),
      referenced_env_vars: [...(res.referencedEnvVars ?? [])],
    };
  }

  async instantiateTemplateBundle(
    input: {
      readonly items: readonly TemplateBundleItemInput[];
      readonly inheritLive?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<InstantiateTemplateResult> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      InstantiateTemplateBundleResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.instantiateTemplateBundle(
          {
            items: input.items.map((item) => ({
              templateId: item.templateId,
              paramsJson: item.paramsJson,
            })),
            inheritLive: input.inheritLive ?? false,
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: false, retryable: false },
    );
    return {
      draft_json: safeParseJson(res.draftJson, {}),
      raw_yaml_preview: res.rawYamlPreview,
      required_components: res.requiredComponents.map(mapComponentRef),
      referenced_env_vars: [...(res.referencedEnvVars ?? [])],
    };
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
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      ComposeRevisionResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.composeRevision(
          {
            composerJson: input.composerJson,
            dryRun: input.dryRun,
            name: input.name ?? '',
            description: input.description ?? '',
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: input.dryRun, retryable: false },
    );
    return {
      valid: res.valid,
      raw_yaml: res.rawYaml,
      required_components: res.requiredComponents.map(mapComponentRef),
      referenced_env_vars: [...(res.referencedEnvVars ?? [])],
      diagnostics: [...res.diagnostics],
      ...(res.revision ? { revision: mapRevision(res.revision) } : {}),
      ...(res.revision ? { deduplicated: res.deduplicated } : {}),
    };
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
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      CreateConfigurationResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.createConfiguration(
          {
            name: input.name,
            description: input.description ?? '',
            platform: input.platform,
            changeNote: input.changeNote ?? '',
            ...(input.rawYaml !== undefined
              ? { rawYaml: input.rawYaml }
              : { composerJson: input.composerJson ?? '' }),
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: false, retryable: false },
    );
    return mapConfigurationDetail(res.configuration);
  }

  async listConfigurations(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly platform?: ConfigurationPlatformView;
      readonly source?: 'RAW_YAML' | 'COMPOSER';
      readonly search?: string;
    },
    actor: FleetActorContext,
  ): Promise<ListConfigurationsResult> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      ListConfigurationsResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.listConfigurations(
          {
            cursor: query.cursor ?? '',
            limit: query.limit ?? 20,
            platform: query.platform ?? '',
            source:
              query.source === 'RAW_YAML'
                ? RevisionSource.REVISION_SOURCE_RAW_YAML
                : query.source === 'COMPOSER'
                  ? RevisionSource.REVISION_SOURCE_COMPOSER
                  : RevisionSource.REVISION_SOURCE_UNSPECIFIED,
            search: query.search ?? '',
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: true, retryable: true },
    );
    return {
      items: res.items.map(mapConfigurationSummary),
      next_cursor: res.nextCursor || null,
    };
  }

  async getConfiguration(
    configId: string,
    actor: FleetActorContext,
  ): Promise<ConfigurationDetailView> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      GetConfigurationResponse
    >(
      this.stub,
      (stub, md, opts, cb) => stub.getConfiguration({ configId }, md, opts, cb),
      { actor, readOnly: true, retryable: true },
    );
    return mapConfigurationDetail(res.configuration);
  }

  async updateConfiguration(
    input: {
      readonly configId: string;
      readonly name?: string;
      readonly description?: string | null;
    },
    actor: FleetActorContext,
  ): Promise<ConfigurationSummaryView> {
    const trimmedDescription =
      typeof input.description === 'string'
        ? input.description.trim()
        : undefined;
    const clearDescription =
      input.description === null || trimmedDescription === '';
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      UpdateConfigurationResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.updateConfiguration(
          {
            configId: input.configId,
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(trimmedDescription !== undefined && !clearDescription
              ? { description: trimmedDescription }
              : {}),
            clearDescription,
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: false, retryable: false },
    );
    return mapConfigurationSummary(res.configuration);
  }

  async listConfigurationRevisions(
    query: {
      readonly configId: string;
      readonly cursor?: string;
      readonly limit?: number;
    },
    actor: FleetActorContext,
  ): Promise<ListConfigurationRevisionsResult> {
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      ListConfigurationRevisionsResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.listConfigurationRevisions(
          {
            configId: query.configId,
            cursor: query.cursor ?? '',
            limit: query.limit ?? 20,
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: true, retryable: true },
    );
    return {
      items: res.items.map(mapConfigurationRevisionSummary),
      next_cursor: res.nextCursor || null,
    };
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
    const res = await this.client.invokeGateway<
      ConfigurationServiceClient,
      CreateConfigurationRevisionResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.createConfigurationRevision(
          {
            configId: input.configId,
            changeNote: input.changeNote ?? '',
            ...(input.rawYaml !== undefined
              ? { rawYaml: input.rawYaml }
              : { composerJson: input.composerJson ?? '' }),
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: false, retryable: false },
    );
    return {
      revision: mapConfigurationRevision(res.revision),
      deduplicated: res.deduplicated,
    };
  }
}

function mapComponentRef(ref: ComponentRef): ComponentRefView {
  return { kind: ref.kind, type: ref.type };
}

function mapSource(source: RevisionSource): RevisionSourceView {
  return source === RevisionSource.REVISION_SOURCE_COMPOSER
    ? 'COMPOSER'
    : 'RAW_YAML';
}

function mapRevision(rev: Revision | undefined): RevisionView {
  return {
    revision_id: rev?.revisionId ?? '',
    config_id: rev?.configId ? rev.configId : null,
    version: rev?.version && rev.version > 0 ? rev.version : null,
    name: rev?.name ? rev.name : null,
    sha256: rev?.sha256 ?? '',
    raw_yaml: rev?.rawYaml ?? '',
    required_components: (rev?.requiredComponents ?? []).map(mapComponentRef),
    referenced_env_vars: [...(rev?.referencedEnvVars ?? [])],
    source: mapSource(
      rev?.source ?? RevisionSource.REVISION_SOURCE_UNSPECIFIED,
    ),
    status: 'VALIDATED',
    description: rev?.description ? rev.description : null,
    change_note: rev?.changeNote ? rev.changeNote : null,
    created_by: rev?.createdBy ?? '',
    created_at: rev?.createdAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

function mapRevisionSummary(sum: RevisionSummary): RevisionView {
  return {
    revision_id: sum.revisionId,
    config_id: sum.configId ? sum.configId : null,
    version: sum.version && sum.version > 0 ? sum.version : null,
    name: sum.name ? sum.name : null,
    sha256: sum.sha256,
    required_components: sum.requiredComponents.map(mapComponentRef),
    source: mapSource(sum.source),
    status: 'VALIDATED',
    description: sum.description ? sum.description : null,
    change_note: sum.changeNote ? sum.changeNote : null,
    created_by: sum.createdBy,
    created_at: sum.createdAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

function mapPlatform(platform: string | undefined): ConfigurationPlatformView {
  return platform === 'windows' ? 'windows' : 'linux';
}

function mapConfigurationSummary(
  cfg: ConfigurationSummary | undefined,
): ConfigurationSummaryView {
  if (!cfg) {
    throw new FleetProtocolError();
  }
  return {
    config_id: cfg.configId,
    name: cfg.name,
    description: cfg.description ? cfg.description : null,
    platform: mapPlatform(cfg.platform),
    latest_version: cfg.latestVersion > 0 ? cfg.latestVersion : 1,
    latest_revision_id: cfg.latestRevisionId,
    latest_revision_sha256: cfg.latestRevisionSha256,
    latest_source: mapSource(cfg.latestSource),
    latest_required_components:
      cfg.latestRequiredComponents.map(mapComponentRef),
    created_by: cfg.createdBy,
    created_at: cfg.createdAt?.toISOString() ?? new Date(0).toISOString(),
    updated_at: cfg.updatedAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

function mapConfigurationRevisionSummary(
  rev: ConfigurationRevisionSummary,
): ConfigurationRevisionSummaryView {
  return {
    revision_id: rev.revisionId,
    config_id: rev.configId,
    version: rev.version > 0 ? rev.version : 1,
    sha256: rev.sha256,
    required_components: rev.requiredComponents.map(mapComponentRef),
    source: mapSource(rev.source),
    status: 'VALIDATED',
    change_note: rev.changeNote ? rev.changeNote : null,
    created_by: rev.createdBy,
    created_at: rev.createdAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

function mapConfigurationRevision(
  rev: ConfigurationRevision | undefined,
): ConfigurationRevisionDetailView {
  return {
    revision_id: rev?.revisionId ?? '',
    config_id: rev?.configId ?? '',
    version: rev?.version && rev.version > 0 ? rev.version : 1,
    sha256: rev?.sha256 ?? '',
    raw_yaml: rev?.rawYaml ?? '',
    required_components: (rev?.requiredComponents ?? []).map(mapComponentRef),
    referenced_env_vars: [...(rev?.referencedEnvVars ?? [])],
    source: mapSource(
      rev?.source ?? RevisionSource.REVISION_SOURCE_UNSPECIFIED,
    ),
    status: 'VALIDATED',
    change_note: rev?.changeNote ? rev.changeNote : null,
    created_by: rev?.createdBy ?? '',
    created_at: rev?.createdAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

function mapConfigurationDetail(
  cfg: ConfigurationDetail | undefined,
): ConfigurationDetailView {
  if (!cfg || !cfg.latestRevision) {
    throw new FleetProtocolError();
  }
  return {
    config_id: cfg.configId,
    name: cfg.name,
    description: cfg.description ? cfg.description : null,
    platform: mapPlatform(cfg.platform),
    latest_version: cfg.latestVersion > 0 ? cfg.latestVersion : 1,
    created_by: cfg.createdBy,
    created_at: cfg.createdAt?.toISOString() ?? new Date(0).toISOString(),
    updated_at: cfg.updatedAt?.toISOString() ?? new Date(0).toISOString(),
    latest_revision: mapConfigurationRevision(cfg.latestRevision),
  };
}

function safeParseJson(raw: string, fallback: unknown): unknown {
  if (!raw || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}
