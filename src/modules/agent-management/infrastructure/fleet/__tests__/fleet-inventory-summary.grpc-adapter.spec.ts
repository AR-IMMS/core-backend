import { Metadata, status, type ServiceError } from '@grpc/grpc-js';
import { FleetProtocolError } from '../../../application/ports/fleet/fleet-errors';
import { FleetGrpcClient } from '../fleet-grpc-client';
import { FleetInventorySummaryGrpcAdapter } from '../fleet-inventory-summary.grpc-adapter';
import { GetInventorySummaryResponseCodec } from '../fleet-inventory-summary.grpc-codec';

describe('FleetInventorySummaryGrpcAdapter & Wire Codec', () => {
  const actor = { actorId: 'user-1', requestId: 'req-1' };

  function makeClient() {
    return new FleetGrpcClient({
      target: '127.0.0.1:18083',
      clientCertificate: '',
      clientKey: '',
      timeoutMs: 1000,
      maxRetries: 1,
      maxRetryDelayMs: 10,
    });
  }

  it('round-trips GetInventorySummary protobuf wire bytes cleanly', () => {
    const generatedAt = new Date('2026-12-10T07:30:00.000Z');
    const encoded = GetInventorySummaryResponseCodec.encode({
      generatedAt,
      totalAgents: '120',
      activeNodes: '98',
      onlineActiveAgents: '90',
      offlineActiveAgents: '6',
      unknownConnectivityActiveAgents: '2',
      staleAgents24h: '5',
      recentlyEnrolled24h: '12',
      byStatus: { active: '98', revoked: '20', unknown: '2' },
      byConfigState: {
        effective: '80',
        inProgress: '10',
        failed: '2',
        driftOrConflict: '1',
        unassigned: '5',
      },
    }).finish();

    const decoded = GetInventorySummaryResponseCodec.decode(encoded);
    expect(decoded.generatedAt?.toISOString()).toBe(generatedAt.toISOString());
    expect(decoded.totalAgents).toBe('120');
    expect(decoded.byStatus).toEqual({
      active: '98',
      revoked: '20',
      unknown: '2',
    });
    expect(decoded.byConfigState).toEqual({
      effective: '80',
      inProgress: '10',
      failed: '2',
      driftOrConflict: '1',
      unassigned: '5',
    });
  });

  it('maps valid GetInventorySummary response and retries transient UNAVAILABLE', async () => {
    let calls = 0;
    const stub = {
      close: () => undefined,
      getInventorySummary: (
        _req: unknown,
        _md: Metadata,
        _opts: unknown,
        cb: (err: ServiceError | null, res: unknown) => void,
      ) => {
        calls += 1;
        if (calls === 1) {
          cb(
            Object.assign(new Error('unavailable'), {
              code: status.UNAVAILABLE,
              metadata: new Metadata(),
            }) as ServiceError,
            undefined,
          );
          return;
        }
        cb(null, {
          generatedAt: new Date('2026-12-10T07:30:00.000Z'),
          totalAgents: '10',
          activeNodes: '7',
          onlineActiveAgents: '5',
          offlineActiveAgents: '1',
          unknownConnectivityActiveAgents: '1',
          staleAgents24h: '1',
          recentlyEnrolled24h: '2',
          byStatus: { active: '7', revoked: '2', unknown: '1' },
          byConfigState: {
            effective: '4',
            inProgress: '1',
            failed: '1',
            driftOrConflict: '0',
            unassigned: '1',
          },
        });
      },
    };
    const adapter = new FleetInventorySummaryGrpcAdapter(
      makeClient(),
      stub as never,
    );

    const result = await adapter.getSummary(actor);
    expect(calls).toBe(2);
    expect(result.totalAgents).toBe(10);
    expect(result.byConfigState.unassigned).toBe(1);
  });

  it('rejects inconsistent counts with FleetProtocolError (fail-closed)', async () => {
    const stub = {
      close: () => undefined,
      getInventorySummary: (
        _req: unknown,
        _md: Metadata,
        _opts: unknown,
        cb: (err: ServiceError | null, res: unknown) => void,
      ) => {
        cb(null, {
          generatedAt: new Date('2026-12-10T07:30:00.000Z'),
          totalAgents: '10',
          activeNodes: '7',
          onlineActiveAgents: '5',
          offlineActiveAgents: '1',
          unknownConnectivityActiveAgents: '1',
          staleAgents24h: '1',
          recentlyEnrolled24h: '2',
          byStatus: { active: '7', revoked: '2', unknown: '99' },
          byConfigState: {
            effective: '4',
            inProgress: '1',
            failed: '1',
            driftOrConflict: '0',
            unassigned: '1',
          },
        });
      },
    };
    const adapter = new FleetInventorySummaryGrpcAdapter(
      makeClient(),
      stub as never,
    );

    await expect(adapter.getSummary(actor)).rejects.toBeInstanceOf(
      FleetProtocolError,
    );
  });
});
