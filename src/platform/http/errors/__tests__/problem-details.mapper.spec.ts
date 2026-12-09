import { ConflictException, NotImplementedException } from '@nestjs/common';
import { mapExceptionToProblemDetails } from '../problem-details.mapper';

describe('mapExceptionToProblemDetails', () => {
  it('preserves a stable domain-specific code supplied by an HTTP exception', () => {
    const problem = mapExceptionToProblemDetails(
      new ConflictException({
        code: 'ROOM_LAYOUT_REVISION_CONFLICT',
        message: 'Reload the Room map and retry.',
      }),
      '/api/v1/asset-topology/rooms/room-1',
      'request-1',
      false,
    );

    expect(problem).toMatchObject({
      status: 409,
      code: 'ROOM_LAYOUT_REVISION_CONFLICT',
      detail: 'Reload the Room map and retry.',
    });
  });

  it('preserves branchTag and fallback on 501 Not Implemented and 409 Conflict responses', () => {
    const deferred = mapExceptionToProblemDetails(
      new NotImplementedException({
        code: 'COMPLEX_CEL_SELECTOR_DEFERRED',
        message: 'CEL selectors are deferred on this trunk.',
        branchTag: 'BRANCH[G07-P01-ComplexCELSelector]',
      }),
      '/api/v1/fleet/policies',
      'req-501',
      false,
    );
    expect(deferred).toEqual({
      type: 'about:blank',
      title: 'Not Implemented',
      status: 501,
      detail: 'CEL selectors are deferred on this trunk.',
      instance: '/api/v1/fleet/policies',
      code: 'COMPLEX_CEL_SELECTOR_DEFERRED',
      request_id: 'req-501',
      branchTag: 'BRANCH[G07-P01-ComplexCELSelector]',
    });

    const fallbackConflict = mapExceptionToProblemDetails(
      new ConflictException({
        code: 'SECRET_LITERAL_REJECTED',
        message: 'Plaintext secret literals are rejected.',
        branchTag: 'BRANCH[G02-P04-VaultKMSSecretInjection]',
        fallback: 'USE_ENV_PLACEHOLDER',
      }),
      '/api/v1/fleet/revisions',
      'req-409',
      false,
    );
    expect(fallbackConflict.branchTag).toBe(
      'BRANCH[G02-P04-VaultKMSSecretInjection]',
    );
    expect(fallbackConflict.fallback).toBe('USE_ENV_PLACEHOLDER');
  });
});
