import { SetMetadata } from '@nestjs/common';

export const API_SCHEMA_VERSION_METADATA = Symbol('http.api-schema-version');

/**
 * Attaches an explicit `schema_version` field to `meta` in standard API
 * envelopes produced by `ApiResponseInterceptor`.
 */
export function ApiSchemaVersion(
  version: string,
): ClassDecorator & MethodDecorator {
  return SetMetadata(API_SCHEMA_VERSION_METADATA, version);
}
