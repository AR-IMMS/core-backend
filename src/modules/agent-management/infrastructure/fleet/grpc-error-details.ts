import type { Metadata } from '@grpc/grpc-js';
import { Status } from '@/generated-fleet/google/rpc/status';
import { ErrorInfo } from '@/generated-fleet/google/rpc/error_details';

export interface DecodedGrpcErrorInfo {
  readonly reason?: string;
  readonly domain?: string;
  readonly branchTag?: string;
  readonly fallback?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

const ERROR_INFO_TYPE_URLS = new Set([
  'type.googleapis.com/google.rpc.ErrorInfo',
  'google.rpc.ErrorInfo',
]);

export function decodeGrpcErrorInfo(
  metadata: Metadata | undefined,
): DecodedGrpcErrorInfo | undefined {
  if (!metadata) return undefined;
  const rawValues = metadata.get('grpc-status-details-bin');
  if (!rawValues || rawValues.length === 0) return undefined;
  const first = rawValues[0];
  const bytes = Buffer.isBuffer(first)
    ? first
    : typeof first === 'string'
      ? Buffer.from(first, 'base64')
      : undefined;
  if (!bytes || bytes.length === 0) return undefined;

  try {
    const rpcStatus = Status.decode(bytes);
    for (const detail of rpcStatus.details ?? []) {
      if (!detail.typeUrl || !ERROR_INFO_TYPE_URLS.has(detail.typeUrl)) {
        continue;
      }
      if (!detail.value || detail.value.length === 0) {
        continue;
      }
      const info = ErrorInfo.decode(detail.value);
      const branchTag = info.metadata?.['branchTag'];
      const fallback = info.metadata?.['fallback'];
      const hasMetadata =
        info.metadata && Object.keys(info.metadata).length > 0;
      return {
        ...(info.reason ? { reason: info.reason } : {}),
        ...(info.domain ? { domain: info.domain } : {}),
        ...(branchTag ? { branchTag } : {}),
        ...(fallback ? { fallback } : {}),
        ...(hasMetadata ? { metadata: { ...info.metadata } } : {}),
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}
