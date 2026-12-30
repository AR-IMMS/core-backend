/* eslint-disable @typescript-eslint/unbound-method */
import type { ConfigService } from '@nestjs/config';
import * as restate from '@restatedev/restate-sdk';
import type { IncidentLifecycleUseCases } from '../../../application/incident-lifecycle.use-cases';
import type { InvestigationContextBuilder } from '../../../application/investigation-context.builder';
import {
  SreAgentDispatchTerminalError,
  type InvestigationContextPayload,
  type SreAgentDispatchPort,
} from '../../../application/investigation-dispatch.port';
import { IncidentInvestigationWorkflow } from '../incident-investigation.workflow';

const dummyContext: InvestigationContextPayload = {
  investigation_id: 'inv-wf-1',
  incident_id: 'inc-wf-1',
  title: 'Latency spike',
  severity: 'HIGH',
  status: 'INVESTIGATING',
  root_asset_ref: 'workload:edge-gateway',
  asset_refs: ['workload:edge-gateway'],
  blast_radius_asset_refs: ['workload:edge-gateway'],
  graph_version: 'agv1',
  assets: [],
  edges: [],
  alerts: [],
  window: { start: '2026-12-12T09:45:00Z', end: '2026-12-12T10:00:00Z' },
};

function makeFakePromise<T>(val: Promise<T>): restate.RestatePromise<T> {
  return {
    map<U>(mapper: (v: T) => U) {
      return val.then(mapper);
    },
  } as unknown as restate.RestatePromise<T>;
}

function setup(
  winner:
    | 'REPORT'
    | 'TIMEOUT'
    | {
        kind: 'SIGNAL';
        signal: { status: 'COMPLETED' | 'FAILED'; failureCode?: string };
      },
) {
  const state = new Map<string, unknown>();
  const lifecycle = {
    startInvestigationRun: jest.fn().mockResolvedValue({ status: 'STARTED' }),
    recordInvestigationFailure: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<IncidentLifecycleUseCases>;
  const contextBuilder = {
    build: jest.fn().mockResolvedValue(dummyContext),
  } as unknown as jest.Mocked<InvestigationContextBuilder>;
  const dispatcher: jest.Mocked<SreAgentDispatchPort> = {
    dispatch: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    get: jest.fn((k: string) =>
      k === 'INCIDENT_INVESTIGATION_TIMEOUT_SECONDS' ? 60 : undefined,
    ),
  } as unknown as ConfigService;

  const resolvedWinner =
    winner === 'REPORT'
      ? { kind: 'SIGNAL' as const, signal: { status: 'COMPLETED' as const } }
      : winner === 'TIMEOUT'
        ? { kind: 'TIMEOUT' as const }
        : winner;

  const raceSpy = jest
    .spyOn(restate.RestatePromise, 'race')
    .mockImplementation(
      () =>
        Promise.resolve(
          resolvedWinner,
        ) as unknown as restate.RestatePromise<never>,
    );

  const ctx = {
    run: jest.fn((_name: string, fn: () => Promise<unknown>) => fn()),
    set: jest.fn((k: string, v: unknown) => state.set(k, v)),
    get: jest.fn((k: string) => Promise.resolve(state.get(k) ?? null)),
    promise: jest.fn(() => ({
      get: () => makeFakePromise(Promise.resolve(true)),
      resolve: jest.fn().mockResolvedValue(undefined),
    })),
    sleep: jest.fn(() => makeFakePromise(Promise.resolve(undefined))),
  } as unknown as restate.WorkflowContext;

  const wf = new IncidentInvestigationWorkflow(
    lifecycle,
    contextBuilder,
    dispatcher,
    config,
  );
  return { wf, ctx, lifecycle, contextBuilder, dispatcher, state, raceSpy };
}

describe('IncidentInvestigationWorkflow', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('completes happy path when report arrives before timeout', async () => {
    const { wf, ctx, lifecycle, dispatcher } = setup('REPORT');
    const outcome = await wf.run(ctx, {
      incidentId: 'inc-wf-1',
      investigationId: 'inv-wf-1',
    });
    expect(outcome).toEqual({ status: 'COMPLETED' });
    expect(dispatcher.dispatch).toHaveBeenCalledWith(dummyContext);
    expect(lifecycle.recordInvestigationFailure).not.toHaveBeenCalled();
  });

  it('returns SKIPPED without dispatching if incident is not OPEN/INVESTIGATING', async () => {
    const { wf, ctx, lifecycle, dispatcher } = setup('REPORT');
    lifecycle.startInvestigationRun.mockResolvedValue({ status: 'SKIPPED' });
    const outcome = await wf.run(ctx, {
      incidentId: 'inc-wf-1',
      investigationId: 'inv-wf-1',
    });
    expect(outcome).toEqual({ status: 'SKIPPED' });
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
  });

  it('records DISPATCH_REJECTED on terminal dispatch failure', async () => {
    const { wf, ctx, lifecycle, dispatcher } = setup('REPORT');
    dispatcher.dispatch.mockRejectedValue(
      new SreAgentDispatchTerminalError('bad payload'),
    );
    const outcome = await wf.run(ctx, {
      incidentId: 'inc-wf-1',
      investigationId: 'inv-wf-1',
    });
    expect(outcome).toEqual({
      status: 'FAILED',
      failureCode: 'DISPATCH_REJECTED',
    });
    expect(lifecycle.recordInvestigationFailure).toHaveBeenCalledWith(
      'inc-wf-1',
      'inv-wf-1',
      'DISPATCH_REJECTED',
    );
  });

  it('records TIMED_OUT when timeout wins the race', async () => {
    const { wf, ctx, lifecycle } = setup('TIMEOUT');
    const outcome = await wf.run(ctx, {
      incidentId: 'inc-wf-1',
      investigationId: 'inv-wf-1',
    });
    expect(outcome).toEqual({ status: 'TIMED_OUT', failureCode: 'TIMED_OUT' });
    expect(lifecycle.recordInvestigationFailure).toHaveBeenCalledWith(
      'inc-wf-1',
      'inv-wf-1',
      'TIMED_OUT',
    );
  });

  it('defaults Restate investigation timeout to 120 seconds when unset', async () => {
    const { wf, ctx } = setup('REPORT');
    const configWithoutTimeout = {
      get: jest.fn(() => undefined),
    } as unknown as ConfigService;
    const defaultWf = new IncidentInvestigationWorkflow(
      (wf as unknown as { lifecycle: IncidentLifecycleUseCases }).lifecycle,
      (wf as unknown as { contextBuilder: InvestigationContextBuilder })
        .contextBuilder,
      (wf as unknown as { dispatcher: SreAgentDispatchPort }).dispatcher,
      configWithoutTimeout,
    );
    await defaultWf.run(ctx, {
      incidentId: 'inc-wf-1',
      investigationId: 'inv-wf-default',
    });
    expect(ctx.sleep).toHaveBeenCalledWith({ seconds: 120 });
  });

  it('aborts early with FAILED when agent sends reportFailed signal before timeout', async () => {
    const { wf, ctx, lifecycle } = setup({
      kind: 'SIGNAL',
      signal: { status: 'FAILED', failureCode: 'AGENT_EXECUTION_ERROR' },
    });
    const outcome = await wf.run(ctx, {
      incidentId: 'inc-wf-1',
      investigationId: 'inv-wf-early-fail',
    });
    expect(outcome).toEqual({
      status: 'FAILED',
      failureCode: 'AGENT_EXECUTION_ERROR',
    });
    expect(lifecycle.recordInvestigationFailure).toHaveBeenCalledWith(
      'inc-wf-1',
      'inv-wf-early-fail',
      'AGENT_EXECUTION_ERROR',
    );
  });
});
