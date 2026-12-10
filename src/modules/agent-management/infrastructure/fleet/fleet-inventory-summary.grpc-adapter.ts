import type { OnModuleDestroy } from '@nestjs/common';
import { FleetProtocolError } from '../../application/ports/fleet/fleet-errors';
import type {
  FleetInventorySummaryPort,
  FleetInventorySummarySnapshot,
} from '../../application/ports/fleet/fleet-inventory-summary.port';
import type { FleetActorContext } from '../../application/ports/fleet/fleet.types';
import { FleetGrpcClient } from './fleet-grpc-client';
import {
  FleetInventorySummaryGrpcClient,
  type FleetInventorySummaryGrpcStub,
  type GetInventorySummaryProtoResponse,
} from './fleet-inventory-summary.grpc-codec';

export type InventorySummaryRpcStub = {
  close(): void;
  getInventorySummary: FleetInventorySummaryGrpcStub['getInventorySummary'];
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
        (target, creds, opts) =>
          new FleetInventorySummaryGrpcClient(target, creds, opts),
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
      GetInventorySummaryProtoResponse
    >(
      this.stub,
      (stub, md, opts, cb) => stub.getInventorySummary({}, md, opts, cb),
      { actor, readOnly: true, retryable: true },
    );
    return mapAndValidateSummary(res);
  }
}

function mapAndValidateSummary(
  res: GetInventorySummaryProtoResponse,
): FleetInventorySummarySnapshot {
  if (
    !(res.generatedAt instanceof Date) ||
    !Number.isFinite(res.generatedAt.getTime()) ||
    !res.byStatus ||
    !res.byConfigState
  ) {
    throw new FleetProtocolError();
  }

  const totalAgents = parseNonNegativeSafeInt(res.totalAgents);
  const activeNodes = parseNonNegativeSafeInt(res.activeNodes);
  const onlineActiveAgents = parseNonNegativeSafeInt(res.onlineActiveAgents);
  const offlineActiveAgents = parseNonNegativeSafeInt(res.offlineActiveAgents);
  const unknownConnectivityActiveAgents = parseNonNegativeSafeInt(
    res.unknownConnectivityActiveAgents,
  );
  const staleAgents24h = parseNonNegativeSafeInt(res.staleAgents24h);
  const recentlyEnrolled24h = parseNonNegativeSafeInt(res.recentlyEnrolled24h);

  const byStatus = {
    active: parseNonNegativeSafeInt(res.byStatus.active),
    revoked: parseNonNegativeSafeInt(res.byStatus.revoked),
    unknown: parseNonNegativeSafeInt(res.byStatus.unknown),
  };

  const byConfigState = {
    effective: parseNonNegativeSafeInt(res.byConfigState.effective),
    inProgress: parseNonNegativeSafeInt(res.byConfigState.inProgress),
    failed: parseNonNegativeSafeInt(res.byConfigState.failed),
    driftOrConflict: parseNonNegativeSafeInt(res.byConfigState.driftOrConflict),
    unassigned: parseNonNegativeSafeInt(res.byConfigState.unassigned),
  };

  if (
    byStatus.active + byStatus.revoked + byStatus.unknown !== totalAgents ||
    onlineActiveAgents +
      offlineActiveAgents +
      unknownConnectivityActiveAgents !==
      byStatus.active ||
    byConfigState.effective +
      byConfigState.inProgress +
      byConfigState.failed +
      byConfigState.driftOrConflict +
      byConfigState.unassigned !==
      byStatus.active ||
    activeNodes > byStatus.active ||
    staleAgents24h > byStatus.active ||
    recentlyEnrolled24h > totalAgents
  ) {
    throw new FleetProtocolError();
  }

  return {
    generatedAt: res.generatedAt,
    totalAgents,
    activeNodes,
    onlineActiveAgents,
    offlineActiveAgents,
    unknownConnectivityActiveAgents,
    staleAgents24h,
    recentlyEnrolled24h,
    byStatus,
    byConfigState,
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
