import { Metadata, status, type ServiceError } from '@grpc/grpc-js';
import { Status } from '@/generated-fleet/google/rpc/status';
import { ErrorInfo } from '@/generated-fleet/google/rpc/error_details';
import { FleetGrpcClient } from '../fleet-grpc-client';
import { decodeGrpcErrorInfo } from '../grpc-error-details';
import {
  FleetBranchDeferredError,
  FleetConflictError,
  FleetPermissionDeniedError,
} from '../../../application/ports/fleet/fleet-errors';

function encodeStatusWithErrorInfo(input: {
  readonly code: number;
  readonly message: string;
  readonly reason: string;
  readonly domain: string;
  readonly branchTag: string;
  readonly fallback?: string;
}): Buffer {
  const errInfoBytes = ErrorInfo.encode({
    reason: input.reason,
    domain: input.domain,
    metadata: {
      branchTag: input.branchTag,
      ...(input.fallback ? { fallback: input.fallback } : {}),
    },
  }).finish();
  return Buffer.from(
    Status.encode({
      code: input.code,
      message: input.message,
      details: [
        {
          typeUrl: 'type.googleapis.com/google.rpc.ErrorInfo',
          value: errInfoBytes,
        },
      ],
    }).finish(),
  );
}

describe('decodeGrpcErrorInfo & FleetGrpcClient gateway translation', () => {
  it('decodes ErrorInfo branchTag and fallback from grpc-status-details-bin', () => {
    const md = new Metadata();
    md.set(
      'grpc-status-details-bin',
      encodeStatusWithErrorInfo({
        code: status.FAILED_PRECONDITION,
        message: 'plaintext secret rejected',
        reason: 'SECRET_LITERAL_REJECTED',
        domain: 'fleet.arimms.internal',
        branchTag: 'BRANCH[G02-P04-VaultKMSSecretInjection]',
        fallback: 'USE_ENV_PLACEHOLDER',
      }),
    );

    expect(decodeGrpcErrorInfo(md)).toEqual({
      reason: 'SECRET_LITERAL_REJECTED',
      domain: 'fleet.arimms.internal',
      branchTag: 'BRANCH[G02-P04-VaultKMSSecretInjection]',
      fallback: 'USE_ENV_PLACEHOLDER',
      metadata: {
        branchTag: 'BRANCH[G02-P04-VaultKMSSecretInjection]',
        fallback: 'USE_ENV_PLACEHOLDER',
      },
    });
  });

  it('propagates actor metadata and maps UNIMPLEMENTED and PERMISSION_DENIED errors', async () => {
    const client = new FleetGrpcClient({
      target: '127.0.0.1:18083',
      clientCertificate: '',
      clientKey: '',
      timeoutMs: 1000,
      maxRetries: 0,
      maxRetryDelayMs: 100,
    });
    let capturedMd: Metadata | undefined;
    const unimplementedStub = {
      close: () => undefined,
      doCall: (
        _req: unknown,
        md: Metadata,
        _opts: unknown,
        cb: (err: ServiceError | null, res: unknown) => void,
      ) => {
        capturedMd = md;
        const mdOut = new Metadata();
        mdOut.set(
          'grpc-status-details-bin',
          encodeStatusWithErrorInfo({
            code: status.UNIMPLEMENTED,
            message: 'CEL selector deferred',
            reason: 'COMPLEX_CEL_SELECTOR_DEFERRED',
            domain: 'fleet.arimms.internal',
            branchTag: 'BRANCH[G07-P01-ComplexCELSelector]',
          }),
        );
        const err = Object.assign(new Error('CEL selector deferred'), {
          code: status.UNIMPLEMENTED,
          details: 'CEL selector deferred',
          metadata: mdOut,
        });
        cb(err, undefined);
      },
    };

    await expect(
      client.invokeGateway(
        unimplementedStub,
        (s, md, opts, cb) => s.doCall({}, md, opts, cb),
        {
          actor: {
            actorId: 'user-7',
            actorRole: 'IT_ADMIN',
            requestId: 'req-77',
            idempotencyKey: '550e8400-e29b-41d4-a716-446655440000',
          },
          readOnly: false,
          retryable: false,
        },
      ),
    ).rejects.toMatchObject({
      name: FleetBranchDeferredError.name,
      code: 'COMPLEX_CEL_SELECTOR_DEFERRED',
      branchTag: 'BRANCH[G07-P01-ComplexCELSelector]',
    });

    expect(capturedMd?.get('x-arimms-actor-id')).toEqual(['user-7']);
    expect(capturedMd?.get('x-arimms-actor-role')).toEqual(['IT_ADMIN']);
    expect(capturedMd?.get('x-arimms-request-id')).toEqual(['req-77']);
    expect(capturedMd?.get('x-idempotency-key')).toEqual([
      '550e8400-e29b-41d4-a716-446655440000',
    ]);

    const deniedStub = {
      close: () => undefined,
      doCall: (
        _req: unknown,
        _md: Metadata,
        _opts: unknown,
        cb: (err: ServiceError | null, res: unknown) => void,
      ) => {
        cb(
          Object.assign(new Error('missing x-arimms-actor-id'), {
            code: status.PERMISSION_DENIED,
            details: 'valid x-arimms-actor-id metadata is required',
            metadata: new Metadata(),
          }),
          undefined,
        );
      },
    };
    await expect(
      client.invokeGateway(
        deniedStub,
        (s, md, opts, cb) => s.doCall({}, md, opts, cb),
        {
          actor: { actorId: '', requestId: 'req-88' },
          readOnly: false,
          retryable: false,
        },
      ),
    ).rejects.toBeInstanceOf(FleetPermissionDeniedError);

    const conflictStub = {
      close: () => undefined,
      doCall: (
        _req: unknown,
        _md: Metadata,
        _opts: unknown,
        cb: (err: ServiceError | null, res: unknown) => void,
      ) => {
        const mdOut = new Metadata();
        mdOut.set(
          'grpc-status-details-bin',
          encodeStatusWithErrorInfo({
            code: status.FAILED_PRECONDITION,
            message: 'secret detected',
            reason: 'SECRET_LITERAL_REJECTED',
            domain: 'fleet.arimms.internal',
            branchTag: 'BRANCH[G02-P04-VaultKMSSecretInjection]',
            fallback: 'USE_ENV_PLACEHOLDER',
          }),
        );
        cb(
          Object.assign(new Error('secret detected'), {
            code: status.FAILED_PRECONDITION,
            details: 'secret detected',
            metadata: mdOut,
          }),
          undefined,
        );
      },
    };
    await expect(
      client.invokeGateway(
        conflictStub,
        (s, md, opts, cb) => s.doCall({}, md, opts, cb),
        {
          actor: { actorId: 'user-7', requestId: 'req-89' },
          readOnly: false,
          retryable: false,
        },
      ),
    ).rejects.toMatchObject({
      name: FleetConflictError.name,
      code: 'SECRET_LITERAL_REJECTED',
      branchTag: 'BRANCH[G02-P04-VaultKMSSecretInjection]',
      fallback: 'USE_ENV_PLACEHOLDER',
    });
  });
});
