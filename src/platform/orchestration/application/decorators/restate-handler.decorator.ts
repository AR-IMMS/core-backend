import { SetMetadata } from '@nestjs/common';

/**
 * Metadata key identifying eligible Restate definition providers.
 */
export const RESTATE_HANDLER_METADATA = Symbol('orchestration.restate-handler');

/**
 * Marks a NestJS provider as a Restate definition provider.
 *
 * This decorator does not automatically register or expose
 * the provider as a Restate service.
 */
export function RestateHandler(): ClassDecorator {
  return SetMetadata(RESTATE_HANDLER_METADATA, true);
}
