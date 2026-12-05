import { randomUUID } from 'node:crypto';

import type {
  BusinessFactEnvelope,
  BusinessFactVersion,
} from '@platform/events';

export const USER_SETUP_REQUESTED_EVENT_TYPE = 'iam.user.setup_requested';
export const USER_SETUP_REQUESTED_EVENT_VERSION = 1 as BusinessFactVersion<1>;

export interface UserSetupRequestedPayload {
  readonly setup_request_id: string;
  readonly user_id: string;
  readonly email: string;
  readonly username: string;
  readonly expires_at: string;
}

export type UserSetupRequestedFact = BusinessFactEnvelope<
  UserSetupRequestedPayload,
  typeof USER_SETUP_REQUESTED_EVENT_TYPE,
  typeof USER_SETUP_REQUESTED_EVENT_VERSION
>;

export function createUserSetupRequestedFact(input: {
  readonly setupRequestId: string;
  readonly userId: string;
  readonly email: string;
  readonly username: string;
  readonly expiresAt: Date;
  readonly occurredAt: Date;
}): UserSetupRequestedFact {
  return {
    event_id: randomUUID(),
    event_type: USER_SETUP_REQUESTED_EVENT_TYPE,
    event_version: USER_SETUP_REQUESTED_EVENT_VERSION,
    producer: 'iam',
    occurred_at: input.occurredAt.toISOString(),
    resource: {
      type: 'iam.user.setup_request',
      id: input.setupRequestId,
      sequence: 1,
    },
    payload: {
      setup_request_id: input.setupRequestId,
      user_id: input.userId,
      email: input.email,
      username: input.username,
      expires_at: input.expiresAt.toISOString(),
    },
    context: {},
  };
}
