import type { OnModuleDestroy } from '@nestjs/common';
import {
  ConfigurationServiceClient,
  RevisionSource,
  RevisionStatus,
  type ComponentRef,
  type ComposeRevisionResponse,
  type CreateRevisionResponse,
  type GetRevisionResponse,
  type InstantiateTemplateBundleResponse,
  type InstantiateTemplateResponse,
  type ListCatalogComponentsResponse,
  type ListRevisionsResponse,
  type ListTemplatesResponse,
  type Revision,
  type RevisionSummary,
  type ValidateConfigResponse,
} from '@/generated-fleet/fleet/v1/configuration';
import type {
  ComponentRefView,
  ComposeRevisionResult,
  CreateRevisionResult,
  FleetConfigurationPort,
  InstantiateTemplateResult,
  ListCatalogComponentsResult,
  ListRevisionsResult,
  ListTemplatesResult,
  RevisionSourceView,
  RevisionStatusView,
  RevisionView,
  TemplateBundleItemInput,
  ValidateConfigResult,
} from '../../application/ports/fleet/fleet-configuration.port';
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
    input: { readonly rawYaml: string; readonly description?: string },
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
}

function mapComponentRef(ref: ComponentRef): ComponentRefView {
  return { kind: ref.kind, type: ref.type };
}

function mapSource(source: RevisionSource): RevisionSourceView {
  switch (source) {
    case RevisionSource.REVISION_SOURCE_RAW_YAML:
      return 'RAW_YAML';
    case RevisionSource.REVISION_SOURCE_COMPOSER:
      return 'COMPOSER';
    default:
      return 'UNSPECIFIED';
  }
}

function mapStatus(st: RevisionStatus): RevisionStatusView {
  return st === RevisionStatus.REVISION_STATUS_VALIDATED
    ? 'VALIDATED'
    : 'UNSPECIFIED';
}

function mapRevision(rev: Revision | undefined): RevisionView {
  return {
    revision_id: rev?.revisionId ?? '',
    sha256: rev?.sha256 ?? '',
    raw_yaml: rev?.rawYaml ?? '',
    required_components: (rev?.requiredComponents ?? []).map(mapComponentRef),
    referenced_env_vars: [...(rev?.referencedEnvVars ?? [])],
    source: mapSource(
      rev?.source ?? RevisionSource.REVISION_SOURCE_UNSPECIFIED,
    ),
    status: mapStatus(
      rev?.status ?? RevisionStatus.REVISION_STATUS_UNSPECIFIED,
    ),
    ...(rev?.description ? { description: rev.description } : {}),
    created_by: rev?.createdBy ?? '',
    created_at: rev?.createdAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

function mapRevisionSummary(sum: RevisionSummary): RevisionView {
  return {
    revision_id: sum.revisionId,
    sha256: sum.sha256,
    required_components: sum.requiredComponents.map(mapComponentRef),
    source: mapSource(sum.source),
    status: mapStatus(sum.status),
    ...(sum.description ? { description: sum.description } : {}),
    created_by: sum.createdBy,
    created_at: sum.createdAt?.toISOString() ?? new Date(0).toISOString(),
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
