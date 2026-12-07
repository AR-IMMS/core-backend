import {
  assertCloseResponse,
  assertCompletion,
  type CloseGateRequest,
  type CloseGateResponse,
} from './fleet-lifecycle.contract';

const request: CloseGateRequest = {
  schema_version: 2,
  node_id: 'node-1',
  operation_id: 'operation-1',
};
const response: CloseGateResponse = {
  node_id: request.node_id,
  operation_id: request.operation_id,
  version: 1,
  previous_state: 'OPEN',
  active_binding: null,
};

describe('Fleet lifecycle wire contract', () => {
  it('accepts a nullable acquisition snapshot', () => {
    expect(() => assertCloseResponse(response, request)).not.toThrow();
  });

  it('accepts an exact active binding', () => {
    expect(() =>
      assertCloseResponse(
        {
          ...response,
          active_binding: {
            installation_id: '11111111-1111-4111-8111-111111111111',
            binding_id: '22222222-2222-4222-8222-222222222222',
          },
        },
        request,
      ),
    ).not.toThrow();
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity])(
    'rejects unsafe fence %s',
    (version) => {
      expect(() =>
        assertCloseResponse({ ...response, version }, request),
      ).toThrow();
    },
  );

  it('rejects a response for another operation or Node', () => {
    expect(() =>
      assertCloseResponse({ ...response, operation_id: 'other' }, request),
    ).toThrow();
    expect(() =>
      assertCloseResponse({ ...response, node_id: 'other' }, request),
    ).toThrow();
  });

  it('rejects an incomplete binding', () => {
    expect(() =>
      assertCloseResponse(
        {
          ...response,
          active_binding: { installation_id: 'agent', binding_id: '' },
        },
        request,
      ),
    ).toThrow();
  });
  it.each([null, undefined, [], 'invalid', {}])(
    'rejects malformed acquisition payload %j',
    (value) => {
      expect(() => assertCloseResponse(value, request)).toThrow();
    },
  );

  it('rejects a missing nullable field or invalid state', () => {
    const { active_binding: ignored, ...missingBinding } = response;
    expect(ignored).toBeNull();
    expect(() => assertCloseResponse(missingBinding, request)).toThrow();
    expect(() =>
      assertCloseResponse({ ...response, previous_state: 'INVALID' }, request),
    ).toThrow();
  });

  it('requires an explicit completion acknowledgement', () => {
    expect(() => assertCompletion({ completed: true })).not.toThrow();
    for (const value of [
      null,
      {},
      { completed: false },
      { completed: 'true' },
    ]) {
      expect(() => assertCompletion(value)).toThrow();
    }
  });
});
