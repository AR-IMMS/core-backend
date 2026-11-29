import * as restate from '@restatedev/restate-sdk';
import {
  assertCloseResponse,
  assertCompletion,
  FLEET_LIFECYCLE_NAME,
  type CloseGateRequest,
  type CompleteGateRequest,
  type FleetLifecycleContract,
  type UnlinkRequest,
} from '../contracts/fleet-lifecycle.contract';

export const TEST_HANDLER_NAME = 'FleetLifecycleTest';

/** Keep the remote service private; only this isolated test caller is public. */
export const fleetLifecycleTestHandler = restate.service({
  name: TEST_HANDLER_NAME,
  handlers: {
    closeGate: async (ctx: restate.Context, request: CloseGateRequest) => {
      const response = await ctx
        .serviceClient<FleetLifecycleContract>({ name: FLEET_LIFECYCLE_NAME })
        .CloseEnrollmentGate(request);
      try {
        assertCloseResponse(response, request);
      } catch {
        throw new restate.TerminalError('Invalid Fleet acquisition snapshot');
      }
      return response;
    },
    unlink: async (ctx: restate.Context, request: UnlinkRequest) => {
      requireSafeVersion(request.gate_version);
      const response = await ctx
        .serviceClient<FleetLifecycleContract>({ name: FLEET_LIFECYCLE_NAME })
        .UnlinkInstallation(request);
      return checkedCompletion(response);
    },
    completeGate: async (
      ctx: restate.Context,
      request: CompleteGateRequest,
    ) => {
      requireSafeVersion(request.version);
      const response = await ctx
        .serviceClient<FleetLifecycleContract>({ name: FLEET_LIFECYCLE_NAME })
        .CompleteEnrollmentGate(request);
      return checkedCompletion(response);
    },
  },
});

/** JS must not round a Go int64 fence into another generation. */
function requireSafeVersion(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new restate.TerminalError('Unsafe gate version', { errorCode: 400 });
  }
}

/** Stop on a malformed remote success; never infer that a mutation succeeded. */
function checkedCompletion(value: unknown) {
  try {
    assertCompletion(value);
    return value;
  } catch {
    throw new restate.TerminalError('Invalid Fleet completion response');
  }
}
