import type { FleetActorContext } from './fleet.types';

export interface ComponentRefView {
  readonly kind: string;
  readonly type: string;
}

export type RevisionSourceView = 'RAW_YAML' | 'COMPOSER';
export type RevisionStatusView = 'VALIDATED';
export type ConfigurationPlatformView = 'linux' | 'windows';

export interface RevisionView {
  readonly revision_id: string;
  readonly config_id: string | null;
  readonly version: number | null;
  readonly name: string | null;
  readonly sha256: string;
  readonly raw_yaml?: string;
  readonly required_components: readonly ComponentRefView[];
  readonly referenced_env_vars?: readonly string[];
  readonly source: RevisionSourceView;
  readonly status: RevisionStatusView;
  readonly description: string | null;
  readonly change_note: string | null;
  readonly created_by: string;
  readonly created_at: string;
}

export interface ConfigurationSummaryView {
  readonly config_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly platform: ConfigurationPlatformView;
  readonly latest_version: number;
  readonly latest_revision_id: string;
  readonly latest_revision_sha256: string;
  readonly latest_source: RevisionSourceView;
  readonly latest_required_components: readonly ComponentRefView[];
  readonly created_by: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ConfigurationRevisionSummaryView {
  readonly revision_id: string;
  readonly config_id: string;
  readonly version: number;
  readonly sha256: string;
  readonly required_components: readonly ComponentRefView[];
  readonly source: RevisionSourceView;
  readonly status: RevisionStatusView;
  readonly change_note: string | null;
  readonly created_by: string;
  readonly created_at: string;
}

export interface ConfigurationRevisionDetailView extends ConfigurationRevisionSummaryView {
  readonly raw_yaml: string;
  readonly referenced_env_vars: readonly string[];
}

export interface ConfigurationDetailView {
  readonly config_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly platform: ConfigurationPlatformView;
  readonly latest_version: number;
  readonly created_by: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly latest_revision: ConfigurationRevisionDetailView;
}

export interface ListConfigurationsResult {
  readonly items: readonly ConfigurationSummaryView[];
  readonly next_cursor: string | null;
}

export interface ListConfigurationRevisionsResult {
  readonly items: readonly ConfigurationRevisionSummaryView[];
  readonly next_cursor: string | null;
}

export interface CreateConfigurationRevisionResult {
  readonly revision: ConfigurationRevisionDetailView;
  readonly deduplicated: boolean;
}

export interface CreateRevisionResult {
  readonly revision: RevisionView;
  readonly deduplicated: boolean;
}

export interface ListRevisionsResult {
  readonly items: readonly RevisionView[];
  readonly next_cursor: string | null;
}

export interface ValidateConfigResult {
  readonly valid: boolean;
  readonly required_components: readonly ComponentRefView[];
  readonly referenced_env_vars: readonly string[];
  readonly diagnostics: readonly string[];
}

export interface CatalogComponentView {
  readonly kind: string;
  readonly type: string;
  readonly display_name: string;
  readonly description: string;
  readonly supported_signals: readonly string[];
  readonly json_schema: unknown;
  readonly supervisor_managed: boolean;
  readonly platforms: readonly string[];
}

export interface ListCatalogComponentsResult {
  readonly catalog_version: string;
  readonly items: readonly CatalogComponentView[];
}

export interface IntegrationTemplateSummaryView {
  readonly template_id: string;
  readonly name: string;
  readonly description: string;
  readonly params_schema: unknown;
  readonly required_components: readonly ComponentRefView[];
  readonly stack?: string;
  readonly signal?: string;
  readonly platforms: readonly string[];
}

export interface ListTemplatesResult {
  readonly items: readonly IntegrationTemplateSummaryView[];
  readonly next_cursor: string | null;
}

export interface InstantiateTemplateResult {
  readonly draft_json: unknown;
  readonly raw_yaml_preview: string;
  readonly required_components: readonly ComponentRefView[];
  readonly referenced_env_vars: readonly string[];
}

export interface TemplateBundleItemInput {
  readonly templateId: string;
  readonly paramsJson: string;
}

export interface ComposeRevisionResult {
  readonly valid: boolean;
  readonly raw_yaml: string;
  readonly required_components: readonly ComponentRefView[];
  readonly referenced_env_vars: readonly string[];
  readonly diagnostics: readonly string[];
  readonly revision?: RevisionView;
  readonly deduplicated?: boolean;
}

export interface FleetConfigurationPort {
  createRevision(
    input: {
      readonly rawYaml: string;
      readonly name?: string;
      readonly description?: string;
    },
    actor: FleetActorContext,
  ): Promise<CreateRevisionResult>;

  getRevision(
    revisionId: string,
    actor: FleetActorContext,
  ): Promise<RevisionView>;

  listRevisions(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly source?: 'RAW_YAML' | 'COMPOSER';
    },
    actor: FleetActorContext,
  ): Promise<ListRevisionsResult>;

  validateConfig(
    rawYaml: string,
    actor: FleetActorContext,
  ): Promise<ValidateConfigResult>;

  listCatalogComponents(
    kind: string | undefined,
    actor: FleetActorContext,
  ): Promise<ListCatalogComponentsResult>;

  listTemplates(
    query: { readonly cursor?: string; readonly limit?: number },
    actor: FleetActorContext,
  ): Promise<ListTemplatesResult>;

  instantiateTemplate(
    input: {
      readonly templateId: string;
      readonly paramsJson: string;
      readonly inheritLive?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<InstantiateTemplateResult>;

  instantiateTemplateBundle(
    input: {
      readonly items: readonly TemplateBundleItemInput[];
      readonly inheritLive?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<InstantiateTemplateResult>;

  composeRevision(
    input: {
      readonly composerJson: string;
      readonly dryRun: boolean;
      readonly name?: string;
      readonly description?: string;
    },
    actor: FleetActorContext,
  ): Promise<ComposeRevisionResult>;

  createConfiguration(
    input: {
      readonly name: string;
      readonly description?: string;
      readonly platform: ConfigurationPlatformView;
      readonly changeNote?: string;
      readonly rawYaml?: string;
      readonly composerJson?: string;
    },
    actor: FleetActorContext,
  ): Promise<ConfigurationDetailView>;

  listConfigurations(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly platform?: ConfigurationPlatformView;
      readonly source?: 'RAW_YAML' | 'COMPOSER';
      readonly search?: string;
    },
    actor: FleetActorContext,
  ): Promise<ListConfigurationsResult>;

  getConfiguration(
    configId: string,
    actor: FleetActorContext,
  ): Promise<ConfigurationDetailView>;

  updateConfiguration(
    input: {
      readonly configId: string;
      readonly name?: string;
      readonly description?: string | null;
    },
    actor: FleetActorContext,
  ): Promise<ConfigurationSummaryView>;

  listConfigurationRevisions(
    query: {
      readonly configId: string;
      readonly cursor?: string;
      readonly limit?: number;
    },
    actor: FleetActorContext,
  ): Promise<ListConfigurationRevisionsResult>;

  createConfigurationRevision(
    input: {
      readonly configId: string;
      readonly rawYaml?: string;
      readonly composerJson?: string;
      readonly changeNote?: string;
    },
    actor: FleetActorContext,
  ): Promise<CreateConfigurationRevisionResult>;
}

export const FLEET_CONFIGURATION_PORT = Symbol('FLEET_CONFIGURATION_PORT');
