import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth } from '@nestjs/swagger';
import { RequirePermissions } from '@modules/iam';
import {
  FleetCascadeUnlinkDisabledError,
  NodeLifecycleCascadeAcceptedError,
  NodeLifecycleOperationNotFoundError,
  NodeLifecycleConflictError,
  NodeLifecycleIdempotencyConflictError,
  NodeLifecycleRejectedError,
} from '../../application/lifecycle/node-lifecycle.errors';
import { NODE_LIFECYCLE_OPERATION_PORT } from '../../application/lifecycle/node-lifecycle-operation.port';
import type { NodeLifecycleOperationPort } from '../../application/lifecycle/node-lifecycle-operation.port';
import { RetireAssetUseCase } from '../../application/assets/retire-asset.use-case';
import { UnretireAssetUseCase } from '../../application/assets/unretire-asset.use-case';
import { PurgeAssetUseCase } from '../../application/assets/purge-asset.use-case';
import { AssetPlacementManagementUseCases } from '../../application/placements/asset-placement-management.use-case';
import { ChangeAssetMaintenanceStateUseCase } from '../../application/assets/asset-maintenance-state.use-case';
import { DomainError } from '../../domain/shared/domain-error';
import { NodeLifecyclePendingError } from '../../application/lifecycle/node-lifecycle-orchestrator';
import { requireAssetAdmin, type AssetHttpRequest } from './asset-http-support';
import { NodeLifecycleOperationListQueryDto } from './node-lifecycle-operation.schemas';
import { createPaginatedResult } from '@platform/http/api/pagination/paginated-result';

@ApiBearerAuth('HumanAccessToken')
@Controller('asset-topology/node-lifecycle-operations')
export class NodeLifecycleOperationController {
  constructor(
    @Inject(NODE_LIFECYCLE_OPERATION_PORT)
    private readonly operations: NodeLifecycleOperationPort,
    private readonly retireAsset: RetireAssetUseCase,
    private readonly placements: AssetPlacementManagementUseCases,
    private readonly maintenance: ChangeAssetMaintenanceStateUseCase,
    @Optional() private readonly unretireAsset?: UnretireAssetUseCase,
    @Optional() private readonly purgeAsset?: PurgeAssetUseCase,
  ) {}

  @Get()
  @RequirePermissions('asset:manage')
  async list(
    @Req() request: AssetHttpRequest,
    @Query() query: NodeLifecycleOperationListQueryDto,
  ) {
    requireAssetAdmin(request);
    const boundedLimit = query.limit ?? 50;
    if (
      !Number.isInteger(boundedLimit) ||
      boundedLimit < 1 ||
      boundedLimit > 100
    )
      throw new ConflictException({ code: 'INVALID_LIMIT' });
    const after = query.cursor
      ? decodeOperationCursor(query.cursor)
      : undefined;
    const page = await this.operations.findPending({
      limit: boundedLimit,
      ...(query.node_id ? { nodeId: query.node_id } : {}),
      ...(query.stage ? { stage: query.stage } : {}),
      ...(after ? { after } : {}),
    });
    const last = page.items.at(-1);
    return createPaginatedResult(page.items.map(serializeOperation), {
      type: 'cursor',
      next_cursor: page.hasMore && last ? encodeOperationCursor(last) : null,
    });
  }

  @Post(':operation_id/retry')
  @RequirePermissions('asset:manage')
  async retry(
    @Req() request: AssetHttpRequest,
    @Param('operation_id') operationId: string,
    @Res({ passthrough: true }) response?: Response,
  ) {
    const actor = requireAssetAdmin(request);
    const operation = await this.operations.findById(operationId);
    if (!operation)
      throw new NotFoundException({
        code: 'NODE_LIFECYCLE_OPERATION_NOT_FOUND',
      });
    try {
      if (operation.action === 'RETIRE')
        await this.retireAsset.execute(operation.nodeId, actor, {
          operationId,
        });
      else if (operation.action === 'UNRETIRE' && this.unretireAsset)
        await this.unretireAsset.execute(operation.nodeId, actor, {
          operationId,
        });
      else if (operation.action === 'UNMAP')
        await this.placements.unmap(operation.nodeId, actor, { operationId });
      else if (operation.action === 'PURGE' && this.purgeAsset)
        await this.purgeAsset.execute(operation.nodeId, actor, { operationId });
      else await this.maintenance.resume(operationId, actor);
      const completed = await this.operations.findById(operationId);
      return serializeOperation(completed ?? operation);
    } catch (error) {
      if (error instanceof NodeLifecycleCascadeAcceptedError) {
        response?.status(202);
        const current = await this.operations.findById(operationId);
        return serializeOperation(current ?? operation);
      }
      if (error instanceof FleetCascadeUnlinkDisabledError) {
        throw new ServiceUnavailableException({
          code: error.code,
          message: error.message,
        });
      }
      if (error instanceof NodeLifecyclePendingError)
        throw new ServiceUnavailableException({
          code: 'NODE_LIFECYCLE_PENDING',
          operation_id: error.operationId,
          stage: error.stage,
        });
      if (
        error instanceof NodeLifecycleConflictError ||
        error instanceof NodeLifecycleIdempotencyConflictError ||
        error instanceof NodeLifecycleRejectedError ||
        error instanceof DomainError
      )
        throw new ConflictException({ code: error.code });
      if (error instanceof NodeLifecycleOperationNotFoundError)
        throw new NotFoundException({
          code: 'NODE_LIFECYCLE_OPERATION_NOT_FOUND',
        });
      throw error;
    }
  }
}

function encodeOperationCursor(
  operation: NonNullable<
    Awaited<ReturnType<NodeLifecycleOperationPort['findById']>>
  >,
): string {
  return Buffer.from(
    JSON.stringify({
      created_at: operation.createdAt.toISOString(),
      operation_id: operation.operationId,
    }),
    'utf8',
  ).toString('base64url');
}

function decodeOperationCursor(cursor: string): {
  readonly createdAt: Date;
  readonly operationId: string;
} {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      Object.keys(parsed).length !== 2 ||
      !('created_at' in parsed) ||
      !('operation_id' in parsed) ||
      typeof parsed.created_at !== 'string' ||
      !Number.isFinite(Date.parse(parsed.created_at)) ||
      typeof parsed.operation_id !== 'string' ||
      parsed.operation_id.trim().length === 0
    )
      throw new Error('invalid cursor');
    return {
      createdAt: new Date(parsed.created_at),
      operationId: parsed.operation_id,
    };
  } catch {
    throw new BadRequestException({ code: 'INVALID_CURSOR' });
  }
}

function serializeOperation(
  operation: NonNullable<
    Awaited<ReturnType<NodeLifecycleOperationPort['findById']>>
  >,
) {
  return {
    operation_id: operation.operationId,
    node_id: operation.nodeId,
    action: operation.action,
    stage: operation.stage,
    ...(operation.safeError ? { error_code: operation.safeError } : {}),
    created_at: operation.createdAt.toISOString(),
    updated_at: operation.updatedAt.toISOString(),
  };
}
