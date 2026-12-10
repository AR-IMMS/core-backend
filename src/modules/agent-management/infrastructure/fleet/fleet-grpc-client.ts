import {
  credentials,
  Metadata,
  status,
  type CallOptions,
  type ClientUnaryCall,
  type ServiceError,
} from '@grpc/grpc-js';
import type { OnModuleDestroy } from '@nestjs/common';
import {
  FleetServiceClient,
  type CancelInvitationRequest,
  type CancelInvitationResponse,
  type CloseEnrollmentGateRequest,
  type CloseEnrollmentGateResponse,
  type CompleteEnrollmentGateRequest,
  type CompleteEnrollmentGateResponse,
  type CreateInvitationRequest,
  type CreateInvitationResponse,
  type GetActiveAgentByNodeRequest,
  type GetActiveAgentByNodeResponse,
  type GetAgentRequest,
  type GetAgentResponse,
  type GetEnrollmentOperationRequest,
  type GetEnrollmentOperationResponse,
  type ListAgentsRequest,
  type ListAgentsResponse,
} from '@/generated/arimms/fleet/v1/fleet';
import {
  FleetBranchDeferredError,
  FleetConflictError,
  FleetInvalidRequestError,
  FleetNotFoundError,
  FleetPermissionDeniedError,
  FleetProtocolError,
  FleetUnavailableError,
} from '../../application/ports/fleet/fleet-errors';
import type { FleetActorContext } from '../../application/ports/fleet/fleet.types';
import { decodeGrpcErrorInfo } from './grpc-error-details';

export interface FleetGrpcConfig {
  readonly target: string;
  readonly clientCertificate: string;
  readonly clientKey: string;
  readonly caCertificate?: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly maxRetryDelayMs: number;
}

export interface FleetGrpcServiceStub {
  createInvitation(
    req: CreateInvitationRequest,
    metadata: Metadata,
    options: Partial<CallOptions>,
    cb: (err: ServiceError | null, res: CreateInvitationResponse) => void,
  ): ClientUnaryCall;
  cancelInvitation(
    req: CancelInvitationRequest,
    metadata: Metadata,
    options: Partial<CallOptions>,
    cb: (err: ServiceError | null, res: CancelInvitationResponse) => void,
  ): ClientUnaryCall;
  getEnrollmentOperation(
    req: GetEnrollmentOperationRequest,
    metadata: Metadata,
    options: Partial<CallOptions>,
    cb: (err: ServiceError | null, res: GetEnrollmentOperationResponse) => void,
  ): ClientUnaryCall;
  getAgent(
    req: GetAgentRequest,
    metadata: Metadata,
    options: Partial<CallOptions>,
    cb: (err: ServiceError | null, res: GetAgentResponse) => void,
  ): ClientUnaryCall;
  listAgents(
    req: ListAgentsRequest,
    metadata: Metadata,
    options: Partial<CallOptions>,
    cb: (err: ServiceError | null, res: ListAgentsResponse) => void,
  ): ClientUnaryCall;
  getActiveAgentByNode(
    req: GetActiveAgentByNodeRequest,
    metadata: Metadata,
    options: Partial<CallOptions>,
    cb: (err: ServiceError | null, res: GetActiveAgentByNodeResponse) => void,
  ): ClientUnaryCall;
  closeEnrollmentGate(
    req: CloseEnrollmentGateRequest,
    metadata: Metadata,
    options: Partial<CallOptions>,
    cb: (err: ServiceError | null, res: CloseEnrollmentGateResponse) => void,
  ): ClientUnaryCall;
  completeEnrollmentGate(
    req: CompleteEnrollmentGateRequest,
    metadata: Metadata,
    options: Partial<CallOptions>,
    cb: (err: ServiceError | null, res: CompleteEnrollmentGateResponse) => void,
  ): ClientUnaryCall;
  close(): void;
}

export interface FleetGrpcCallOptions {
  readonly actor: FleetActorContext;
  readonly readOnly: boolean;
  readonly retryable: boolean;
}

export class FleetGrpcClient implements OnModuleDestroy {
  private readonly client: FleetGrpcServiceStub | null;

  constructor(
    private readonly config: FleetGrpcConfig,
    stub?: FleetGrpcServiceStub,
    private readonly delay: (milliseconds: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    if (stub) {
      this.client = stub;
      return;
    }
    this.client = createClientStub(config);
  }

  onModuleDestroy(): void {
    this.close();
  }

  close(): void {
    this.client?.close();
  }

  async invoke<TResponse>(
    call: (
      stub: FleetGrpcServiceStub,
      metadata: Metadata,
      options: Partial<CallOptions>,
      callback: (err: ServiceError | null, response: TResponse) => void,
    ) => void,
    options: FleetGrpcCallOptions,
  ): Promise<TResponse> {
    if (!this.client) {
      throw new FleetUnavailableError(!options.readOnly);
    }
    return this.invokeStub(
      this.client,
      call,
      options,
      translateLegacyGrpcError,
    );
  }

  async invokeGateway<TStub extends { close(): void }, TResponse>(
    stub: TStub | null,
    call: (
      clientStub: TStub,
      metadata: Metadata,
      options: Partial<CallOptions>,
      callback: (err: ServiceError | null, response: TResponse) => void,
    ) => void,
    options: FleetGrpcCallOptions,
  ): Promise<TResponse> {
    if (!stub) {
      throw new FleetUnavailableError(!options.readOnly);
    }
    return this.invokeStub(stub, call, options, translateGatewayGrpcError);
  }

  createServiceClient<TStub extends { close(): void }>(
    factory: (
      target: string,
      creds: ReturnType<typeof credentials.createSsl>,
      channelOptions: Record<string, unknown>,
    ) => TStub,
  ): TStub | null {
    if (
      !this.config.target?.trim() ||
      !this.config.clientCertificate.trim() ||
      !this.config.clientKey.trim()
    ) {
      return null;
    }
    try {
      const creds = credentials.createSsl(
        this.config.caCertificate
          ? Buffer.from(this.config.caCertificate, 'utf8')
          : null,
        Buffer.from(this.config.clientKey, 'utf8'),
        Buffer.from(this.config.clientCertificate, 'utf8'),
      );
      return factory(this.config.target, creds, {
        'grpc.enable_http_proxy': 0,
      });
    } catch {
      return null;
    }
  }

  private async invokeStub<TStub, TResponse>(
    stub: TStub,
    call: (
      clientStub: TStub,
      metadata: Metadata,
      options: Partial<CallOptions>,
      callback: (err: ServiceError | null, response: TResponse) => void,
    ) => void,
    options: FleetGrpcCallOptions,
    translate: (error: ServiceError | undefined, readOnly: boolean) => Error,
  ): Promise<TResponse> {
    const maxAttempts = options.retryable ? this.config.maxRetries + 1 : 1;
    const deadlineMs = Date.now() + this.config.timeoutMs;
    const metadata = buildMetadata(options.actor);

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs <= 0) {
        throw new FleetUnavailableError(!options.readOnly);
      }
      try {
        return await invokeOnce(stub, call, metadata, new Date(deadlineMs));
      } catch (error) {
        const grpcError = asServiceError(error);
        if (
          options.retryable &&
          grpcError?.code === status.UNAVAILABLE &&
          attempt + 1 < maxAttempts
        ) {
          const waitMs = Math.min(
            100 * 2 ** attempt,
            this.config.maxRetryDelayMs,
          );
          if (waitMs < deadlineMs - Date.now()) {
            await this.delay(waitMs);
            continue;
          }
        }
        throw translate(grpcError, options.readOnly);
      }
    }
    throw new FleetUnavailableError(!options.readOnly);
  }
}

function createClientStub(
  config: FleetGrpcConfig,
): FleetGrpcServiceStub | null {
  if (!config.clientCertificate.trim() || !config.clientKey.trim()) {
    return null;
  }
  try {
    const creds = credentials.createSsl(
      config.caCertificate ? Buffer.from(config.caCertificate, 'utf8') : null,
      Buffer.from(config.clientKey, 'utf8'),
      Buffer.from(config.clientCertificate, 'utf8'),
    );
    return new FleetServiceClient(config.target, creds, {
      'grpc.enable_http_proxy': 0,
    });
  } catch {
    return null;
  }
}

function buildMetadata(actor: FleetActorContext): Metadata {
  const metadata = new Metadata();
  if (actor.actorId?.trim()) {
    metadata.set('x-arimms-actor-id', actor.actorId.trim());
  }
  if (actor.actorRole?.trim()) {
    metadata.set('x-arimms-actor-role', actor.actorRole.trim());
  }
  if (actor.requestId.trim()) {
    metadata.set('x-request-id', actor.requestId);
    metadata.set('x-arimms-request-id', actor.requestId);
  }
  if (actor.idempotencyKey?.trim()) {
    metadata.set('x-idempotency-key', actor.idempotencyKey.trim());
    metadata.set('idempotency-key', actor.idempotencyKey.trim());
  }
  return metadata;
}

function invokeOnce<TStub, TResponse>(
  stub: TStub,
  call: (
    stub: TStub,
    metadata: Metadata,
    options: Partial<CallOptions>,
    callback: (err: ServiceError | null, response: TResponse) => void,
  ) => void,
  metadata: Metadata,
  deadline: Date,
): Promise<TResponse> {
  return new Promise<TResponse>((resolve, reject) => {
    call(stub, metadata, { deadline }, (error, response) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(response);
    });
  });
}

function asServiceError(error: unknown): ServiceError | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'number'
  ) {
    return error as ServiceError;
  }
  return undefined;
}

function translateLegacyGrpcError(
  error: ServiceError | undefined,
  readOnly: boolean,
): Error {
  switch (error?.code) {
    case status.NOT_FOUND:
      return new FleetNotFoundError();
    case status.FAILED_PRECONDITION:
      return new FleetConflictError('FLEET_CONFLICT');
    case status.INVALID_ARGUMENT:
      return new FleetProtocolError();
    case status.UNAVAILABLE:
    case status.DEADLINE_EXCEEDED:
    case status.CANCELLED:
    case status.RESOURCE_EXHAUSTED:
      return new FleetUnavailableError(!readOnly);
    case status.UNAUTHENTICATED:
    case status.PERMISSION_DENIED:
    case status.INTERNAL:
    default:
      return new FleetUnavailableError(!readOnly);
  }
}

function translateGatewayGrpcError(
  error: ServiceError | undefined,
  readOnly: boolean,
): Error {
  const info = decodeGrpcErrorInfo(error?.metadata);
  const detail = error?.details || error?.message || '';
  switch (error?.code) {
    case status.NOT_FOUND:
      return new FleetNotFoundError();
    case status.UNIMPLEMENTED:
      return new FleetBranchDeferredError(
        info?.reason || 'BRANCH_CAPABILITY_DEFERRED',
        detail || 'Requested capability is not implemented on this trunk',
        info?.branchTag || 'BRANCH[UNSPECIFIED]',
        info?.fallback,
      );
    case status.FAILED_PRECONDITION:
      return new FleetConflictError(
        info?.reason || 'FLEET_CONFLICT',
        detail || undefined,
        info?.branchTag,
        info?.fallback,
      );
    case status.ALREADY_EXISTS:
      return new FleetConflictError(
        info?.reason || 'FLEET_ALREADY_EXISTS',
        detail || undefined,
        info?.branchTag,
        info?.fallback,
      );
    case status.INVALID_ARGUMENT:
      return new FleetInvalidRequestError(
        info?.reason || 'INVALID_ARGUMENT',
        detail || 'Fleet rejected invalid request arguments',
      );
    case status.PERMISSION_DENIED:
      return new FleetPermissionDeniedError(
        info?.reason || 'FLEET_PERMISSION_DENIED',
        detail || 'Caller lacks required Fleet actor authorization metadata',
      );
    case status.UNAVAILABLE:
    case status.DEADLINE_EXCEEDED:
    case status.CANCELLED:
    case status.RESOURCE_EXHAUSTED:
    case status.UNAUTHENTICATED:
    case status.INTERNAL:
    default:
      return new FleetUnavailableError(!readOnly);
  }
}
