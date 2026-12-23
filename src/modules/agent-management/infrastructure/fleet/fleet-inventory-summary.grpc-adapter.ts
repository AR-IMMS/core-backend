import type { OnModuleDestroy } from '@nestjs/common';
import {
  FleetServiceClient,
  type GetInventorySummaryResponse,
} from '@/generated/arimms/fleet/v1/fleet';
import { FleetProtocolError } from '../../application/ports/fleet/fleet-errors';
import type {
  FleetInventorySummaryPort,
  FleetInventorySummarySnapshot,
} from '../../application/ports/fleet/fleet-inventory-summary.port';
import type { FleetActorContext } from '../../application/ports/fleet/fleet.types';
import { FleetGrpcClient } from './fleet-grpc-client';

export type InventorySummaryRpcStub = {
  close(): void;
  getInventorySummary: FleetServiceClient['getInventorySummary'];
};

export class FleetInventorySummaryGrpcAdapter
  implements FleetInventorySummaryPort, OnModuleDestroy
{
  private readonly stub: InventorySummaryRpcStub | null;

  constructor(
    private readonly client: FleetGrpcClient,
    stub?: InventorySummaryRpcStub,
  ) {
    this.stub =
      stub ??
      client.createServiceClient(
        (target, creds, opts) => new FleetServiceClient(target, creds, opts),
      );
  }

  onModuleDestroy(): void {
    this.stub?.close();
  }

  async getSummary(
    actor: FleetActorContext,
  ): Promise<FleetInventorySummarySnapshot> {
    const res = await this.client.invokeGateway<
      InventorySummaryRpcStub,
      GetInventorySummaryResponse
    >(
      this.stub,
      (stub, md, opts, cb) => stub.getInventorySummary({}, md, opts, cb),
      { actor, readOnly: true, retryable: true },
    );
    return mapAndValidateSummary(res);
  }
}

function mapAndValidateSummary(
  res: GetInventorySummaryResponse,
): FleetInventorySummarySnapshot {
  if (
    !(res.generatedAt instanceof Date) ||
    !Number.isFinite(res.generatedAt.getTime()) ||
    !res.lifecycle?.byTrustStatus ||
    !res.connectivity?.byStatus ||
    !res.configuration?.byState
  ) {
    throw new FleetProtocolError();
  }

  const totalAgents = parseNonNegativeSafeInt(res.lifecycle.totalAgents);
  const activeNodes = parseNonNegativeSafeInt(res.lifecycle.activeNodes);
  const recentlyEnrolled24h = parseNonNegativeSafeInt(
    res.lifecycle.recentlyEnrolled24h,
  );
  const byTrustStatus = {
    active: parseNonNegativeSafeInt(res.lifecycle.byTrustStatus.active),
    revoked: parseNonNegativeSafeInt(res.lifecycle.byTrustStatus.revoked),
  };
  const pendingInvitations = parseNonNegativeSafeInt(
    res.lifecycle.pendingInvitations ?? '0',
  );

  const byStatus = {
    online: parseNonNegativeSafeInt(res.connectivity.byStatus.online),
    offline: parseNonNegativeSafeInt(res.connectivity.byStatus.offline),
  };
  const stale24h = parseNonNegativeSafeInt(res.connectivity.stale24h);
  const rawRate = res.connectivity.onlineRate;
  if (!Number.isFinite(rawRate) || rawRate < 0 || rawRate > 1) {
    throw new FleetProtocolError();
  }

  const byState = {
    converged: parseNonNegativeSafeInt(res.configuration.byState.converged),
    pending: parseNonNegativeSafeInt(res.configuration.byState.pending),
    error: parseNonNegativeSafeInt(res.configuration.byState.error),
    unassigned: parseNonNegativeSafeInt(res.configuration.byState.unassigned),
  };

  const expectedOnlineRate =
    byTrustStatus.active > 0
      ? Number((byStatus.online / byTrustStatus.active).toFixed(4))
      : 0;

  if (
    byTrustStatus.active + byTrustStatus.revoked !== totalAgents ||
    byStatus.online + byStatus.offline !== byTrustStatus.active ||
    byState.converged + byState.pending + byState.error + byState.unassigned !==
      byTrustStatus.active ||
    activeNodes > byTrustStatus.active ||
    stale24h > byStatus.offline ||
    recentlyEnrolled24h > totalAgents ||
    Math.abs(rawRate - expectedOnlineRate) > 1e-6
  ) {
    throw new FleetProtocolError();
  }

  return {
    generatedAt: res.generatedAt,
    lifecycle: {
      totalAgents,
      activeNodes,
      recentlyEnrolled24h,
      byTrustStatus,
      pendingInvitations,
    },
    connectivity: {
      byStatus,
      onlineRate: expectedOnlineRate,
      stale24h,
    },
    configuration: {
      byState,
    },
  };
}

function parseNonNegativeSafeInt(value: string): number {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new FleetProtocolError();
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new FleetProtocolError();
  }
  return parsed;
}
