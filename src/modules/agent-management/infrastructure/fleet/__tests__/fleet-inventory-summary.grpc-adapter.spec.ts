import { Metadata, status, type ServiceError } from '@grpc/grpc-js';
import { GetInventorySummaryResponse } from '@/generated/arimms/fleet/v1/fleet';
import { FleetProtocolError } from '../../../application/ports/fleet/fleet-errors';
import { FleetGrpcClient } from '../fleet-grpc-client';
import { FleetInventorySummaryGrpcAdapter } from '../fleet-inventory-summary.grpc-adapter';

describe('FleetInventorySummaryGrpcAdapter & Generated Codec', () => {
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
    const generatedAt = new Date('2026-12-14T04:18:00.000Z');
    const encoded = GetInventorySummaryResponse.encode({
      generatedAt,
      lifecycle: {
        totalAgents: '120',
        activeNodes: '98',
        recentlyEnrolled24h: '6',
        byTrustStatus: { active: '100', revoked: '20' },
        pendingInvitations: '3',
      },
      connectivity: {
        byStatus: { online: '92', offline: '8' },
        onlineRate: 0.92,
        stale24h: '3',
      },
      configuration: {
        byState: {
          converged: '84',
          pending: '7',
          error: '2',
          unassigned: '7',
        },
      },
    }).finish();

    const decoded = GetInventorySummaryResponse.decode(encoded);
    expect(decoded.generatedAt?.toISOString()).toBe(generatedAt.toISOString());
    expect(decoded.lifecycle).toEqual({
      totalAgents: '120',
      activeNodes: '98',
      recentlyEnrolled24h: '6',
      byTrustStatus: { active: '100', revoked: '20' },
      pendingInvitations: '3',
    });
    expect(decoded.connectivity).toEqual({
      byStatus: { online: '92', offline: '8' },
      onlineRate: 0.92,
      stale24h: '3',
    });
    expect(decoded.configuration).toEqual({
      byState: {
        converged: '84',
        pending: '7',
        error: '2',
        unassigned: '7',
      },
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
          generatedAt: new Date('2026-12-14T04:18:00.000Z'),
          lifecycle: {
            totalAgents: '11',
            activeNodes: '8',
            recentlyEnrolled24h: '2',
            byTrustStatus: { active: '9', revoked: '2' },
            pendingInvitations: '4',
          },
          connectivity: {
            byStatus: { online: '3', offline: '6' },
            onlineRate: 0.3333,
            stale24h: '1',
          },
          configuration: {
            byState: {
              converged: '5',
              pending: '2',
              error: '1',
              unassigned: '1',
            },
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
    expect(result.lifecycle.totalAgents).toBe(11);
    expect(result.connectivity.onlineRate).toBe(0.3333);
    expect(result.configuration.byState.unassigned).toBe(1);
  });

  it('rejects inconsistent counts, stale > offline, or rate mismatch with FleetProtocolError', async () => {
    const baseValid = () => ({
      generatedAt: new Date('2026-12-14T04:18:00.000Z'),
      lifecycle: {
        totalAgents: '11',
        activeNodes: '8',
        recentlyEnrolled24h: '2',
        byTrustStatus: { active: '9', revoked: '2' },
      },
      connectivity: {
        byStatus: { online: '3', offline: '6' },
        onlineRate: 0.3333,
        stale24h: '1',
      },
      configuration: {
        byState: {
          converged: '5',
          pending: '2',
          error: '1',
          unassigned: '1',
        },
      },
    });

    const invalidCases = [
      (() => {
        const x = baseValid();
        x.lifecycle.totalAgents = '99';
        return x;
      })(),
      (() => {
        const x = baseValid();
        x.connectivity.stale24h = '7';
        return x;
      })(),
      (() => {
        const x = baseValid();
        x.connectivity.onlineRate = 0.5;
        return x;
      })(),
    ];

    for (const payload of invalidCases) {
      const stub = {
        close: () => undefined,
        getInventorySummary: (
          _req: unknown,
          _md: Metadata,
          _opts: unknown,
          cb: (err: ServiceError | null, res: unknown) => void,
        ) => cb(null, payload),
      };
      const adapter = new FleetInventorySummaryGrpcAdapter(
        makeClient(),
        stub as never,
      );
      await expect(adapter.getSummary(actor)).rejects.toBeInstanceOf(
        FleetProtocolError,
      );
    }
  });
});
