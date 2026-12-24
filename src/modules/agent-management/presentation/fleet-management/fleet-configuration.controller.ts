import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { PaginatedResult } from '@platform/http/api/pagination/paginated-result';
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam';
import { FleetConfigurationService } from '../../application/fleet/fleet-configuration.service';
import { FleetBranchDeferredError } from '../../application/ports/fleet/fleet-errors';
import { fleetResponse } from '../fleet-enrollment/fleet-api-errors';
import {
  ComposeRevisionBodyDto,
  ConfigIdParamsDto,
  CreateConfigurationBodyDto,
  CreateConfigurationRevisionBodyDto,
  CreateRevisionBodyDto,
  InstantiateTemplateBodyDto,
  InstantiateTemplateBundleBodyDto,
  ListCatalogQueryDto,
  ListConfigurationRevisionsQueryDto,
  ListConfigurationsQueryDto,
  ListRevisionsQueryDto,
  ListTemplatesQueryDto,
  RevisionIdParamsDto,
  TemplateIdParamsDto,
  UpdateConfigurationBodyDto,
  ValidateConfigBodyDto,
} from './fleet-management.dto';
import {
  assertNoDeferredAbacOrTenant,
  buildFleetActor,
} from './idempotency-key.util';

@ApiTags('Fleet Configuration')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet')
export class FleetConfigurationController {
  constructor(private readonly config: FleetConfigurationService) {}

  @Get('configurations')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'List 2-tier Fleet Configurations' })
  @ApiOkResponse({ description: 'Cursor-paginated Fleet Configurations.' })
  listConfigurations(
    @Query() query: ListConfigurationsQueryDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      assertNoDeferredAbacOrTenant(query);
      const page = await this.config.listConfigurations(
        {
          cursor: query.cursor,
          limit: query.limit,
          platform: query.platform,
          source: query.source,
          search: query.search,
        },
        buildFleetActor(principal, request),
      );
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.next_cursor,
      });
    });
  }

  @Post('configurations')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('fleet:config:write')
  @ApiOperation({
    summary: 'Create a Configuration and its initial Revision (v1) atomically',
  })
  @ApiCreatedResponse({ description: 'Configuration and Revision v1 created.' })
  createConfiguration(
    @Body() body: CreateConfigurationBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      const composerJson =
        body.composer_json === undefined
          ? undefined
          : typeof body.composer_json === 'string'
            ? body.composer_json
            : JSON.stringify(body.composer_json);
      return this.config.createConfiguration(
        {
          name: body.name,
          description: body.description,
          platform: body.platform,
          changeNote: body.change_note,
          rawYaml: body.raw_yaml,
          composerJson,
        },
        buildFleetActor(principal, request),
      );
    });
  }

  @Get('configurations/:configId')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'Read a Configuration and its latest Revision' })
  @ApiParam({ name: 'configId', required: true, type: String })
  @ApiOkResponse({ description: 'Configuration detail with latest_revision.' })
  @ApiNotFoundResponse({ description: 'Configuration was not found.' })
  getConfiguration(
    @Param() params: ConfigIdParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.config.getConfiguration(
        params.configId,
        buildFleetActor(principal, request),
      ),
    );
  }

  @Patch('configurations/:configId')
  @RequirePermissions('fleet:config:write')
  @ApiOperation({
    summary:
      'Update Configuration name or description without creating a revision',
  })
  @ApiParam({ name: 'configId', required: true, type: String })
  @ApiOkResponse({ description: 'Updated Configuration summary.' })
  @ApiNotFoundResponse({ description: 'Configuration was not found.' })
  updateConfiguration(
    @Param() params: ConfigIdParamsDto,
    @Body() body: UpdateConfigurationBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      return this.config.updateConfiguration(
        {
          configId: params.configId,
          name: body.name,
          description: body.description,
        },
        buildFleetActor(principal, request),
      );
    });
  }

  @Get('configurations/:configId/revisions')
  @RequirePermissions('fleet:read')
  @ApiOperation({
    summary: 'List version history of a Configuration (version DESC)',
  })
  @ApiParam({ name: 'configId', required: true, type: String })
  @ApiOkResponse({ description: 'Cursor-paginated Configuration Revisions.' })
  @ApiNotFoundResponse({ description: 'Configuration was not found.' })
  listConfigurationRevisions(
    @Param() params: ConfigIdParamsDto,
    @Query() query: ListConfigurationRevisionsQueryDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      assertNoDeferredAbacOrTenant(query);
      const page = await this.config.listConfigurationRevisions(
        {
          configId: params.configId,
          cursor: query.cursor,
          limit: query.limit,
        },
        buildFleetActor(principal, request),
      );
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.next_cursor,
      });
    });
  }

  @Post('configurations/:configId/revisions')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('fleet:config:write')
  @ApiOperation({
    summary: 'Save a new immutable Revision version v(n+1) for a Configuration',
  })
  @ApiParam({ name: 'configId', required: true, type: String })
  @ApiCreatedResponse({
    description: 'Revision v(n+1) created (or deduplicated against latest).',
  })
  createConfigurationRevision(
    @Param() params: ConfigIdParamsDto,
    @Body() body: CreateConfigurationRevisionBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      assertNoDeferredAbacOrTenant(body);
      const composerJson =
        body.composer_json === undefined
          ? undefined
          : typeof body.composer_json === 'string'
            ? body.composer_json
            : JSON.stringify(body.composer_json);
      const res = await this.config.createConfigurationRevision(
        {
          configId: params.configId,
          rawYaml: body.raw_yaml,
          composerJson,
          changeNote: body.change_note,
        },
        buildFleetActor(principal, request),
      );
      return {
        ...res.revision,
        deduplicated: res.deduplicated,
      };
    });
  }

  @Post('revisions')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('fleet:config:write')
  @ApiOperation({ summary: 'Create an immutable validated Config Revision' })
  @ApiCreatedResponse({
    description: 'Immutable Config Revision created (or deduplicated).',
  })
  createRevision(
    @Body() body: CreateRevisionBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      assertNoDeferredAbacOrTenant(body);
      const res = await this.config.createRevision(
        {
          rawYaml: body.raw_yaml,
          name: body.name,
          description: body.description,
        },
        buildFleetActor(principal, request),
      );
      return {
        ...res.revision,
        deduplicated: res.deduplicated,
      };
    });
  }

  @Post('revisions/validate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('fleet:config:write')
  @ApiOperation({ summary: 'Dry-run Secret Guard and otelcol validate' })
  @ApiOkResponse({ description: 'Configuration validation result.' })
  validateConfig(
    @Body() body: ValidateConfigBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      return this.config.validateConfig(
        body.raw_yaml,
        buildFleetActor(principal, request),
      );
    });
  }

  @Get('revisions')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'List immutable Config Revisions' })
  @ApiOkResponse({ description: 'Cursor-paginated Config Revisions.' })
  listRevisions(
    @Query() query: ListRevisionsQueryDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      assertNoDeferredAbacOrTenant(query);
      const page = await this.config.listRevisions(
        { cursor: query.cursor, limit: query.limit, source: query.source },
        buildFleetActor(principal, request),
      );
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.next_cursor,
      });
    });
  }

  @Get('revisions/:revisionId')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'Read a single Config Revision' })
  @ApiParam({ name: 'revisionId', required: true, type: String })
  @ApiOkResponse({ description: 'Config Revision details.' })
  @ApiNotFoundResponse({ description: 'Config Revision was not found.' })
  getRevision(
    @Param() params: RevisionIdParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.config.getRevision(
        params.revisionId,
        buildFleetActor(principal, request),
      ),
    );
  }

  @Get('catalog/components')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'List curated ar-imms-otelcol component catalog' })
  @ApiOkResponse({ description: 'Curated component catalog.' })
  listCatalogComponents(
    @Query() query: ListCatalogQueryDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.config.listCatalogComponents(
        query.kind,
        buildFleetActor(principal, request),
      ),
    );
  }

  @Get('templates')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'List Copy-on-Create Integration Templates' })
  @ApiOkResponse({ description: 'Cursor-paginated Integration Templates.' })
  listTemplates(
    @Query() query: ListTemplatesQueryDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      const page = await this.config.listTemplates(
        { cursor: query.cursor, limit: query.limit },
        buildFleetActor(principal, request),
      );
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.next_cursor,
      });
    });
  }

  @Post('templates/instantiate-bundle')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('fleet:config:write')
  @ApiOperation({
    summary: 'Instantiate and deterministically merge multiple template drafts',
  })
  @ApiOkResponse({ description: 'Merged template bundle draft.' })
  instantiateTemplateBundle(
    @Body() body: InstantiateTemplateBundleBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      return this.config.instantiateTemplateBundle(
        {
          items: body.items.map((item) => ({
            templateId: item.template_id,
            paramsJson: JSON.stringify(item.params ?? {}),
          })),
          inheritLive: body.inherit_live,
        },
        buildFleetActor(principal, request),
      );
    });
  }

  @Post('templates/:templateId/instantiate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('fleet:config:write')
  @ApiOperation({ summary: 'Instantiate an independent template draft' })
  @ApiParam({ name: 'templateId', required: true, type: String })
  @ApiOkResponse({ description: 'Instantiated template draft.' })
  @ApiNotFoundResponse({ description: 'Template was not found.' })
  instantiateTemplate(
    @Param() params: TemplateIdParamsDto,
    @Body() body: InstantiateTemplateBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      return this.config.instantiateTemplate(
        {
          templateId: params.templateId,
          paramsJson: JSON.stringify(body.params ?? {}),
          inheritLive: body.inherit_live,
        },
        buildFleetActor(principal, request),
      );
    });
  }

  @Post('composer/compile')
  @RequirePermissions('fleet:config:write')
  @ApiOperation({
    summary: 'Compile Composer JSON (1-way) to Native OTel YAML / Revision',
  })
  @ApiCreatedResponse({
    description: 'Compiled Config Revision created (when dry_run is false).',
  })
  @ApiOkResponse({
    description: 'Dry-run Composer compile result (when dry_run is true).',
  })
  composeRevision(
    @Body() body: ComposeRevisionBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
    @Res({ passthrough: true }) response: Response,
  ) {
    return fleetResponse(async () => {
      assertNoDeferredAbacOrTenant(body);
      if (body.two_way_sync) {
        throw new FleetBranchDeferredError(
          'TWO_WAY_SYNC_DEFERRED',
          'Two-way YAML-to-JSON sync is deferred on this trunk.',
          'BRANCH[G03-P02-TwoWayYAMLToJSONSync]',
        );
      }
      const composerJson =
        typeof body.composer_json === 'string'
          ? body.composer_json
          : JSON.stringify(body.composer_json);
      const res = await this.config.composeRevision(
        {
          composerJson,
          dryRun: body.dry_run,
          name: body.name,
          description: body.description,
        },
        buildFleetActor(principal, request),
      );
      response.status(body.dry_run ? HttpStatus.OK : HttpStatus.CREATED);
      if (res.revision) {
        return {
          ...res.revision,
          valid: res.valid,
          diagnostics: res.diagnostics,
          deduplicated: res.deduplicated ?? false,
          referenced_env_vars: res.referenced_env_vars,
        };
      }
      return {
        valid: res.valid,
        raw_yaml: res.raw_yaml,
        required_components: res.required_components,
        referenced_env_vars: res.referenced_env_vars,
        diagnostics: res.diagnostics,
      };
    });
  }
}
