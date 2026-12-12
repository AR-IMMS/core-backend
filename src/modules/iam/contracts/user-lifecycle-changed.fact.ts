import { randomUUID } from 'node:crypto';

import type {
  BusinessFactEnvelope,
  BusinessFactVersion,
} from '@platform/events';

export const USER_LIFECYCLE_CHANGED_EVENT_TYPE = 'iam.user.lifecycle_changed';
export const USER_LIFECYCLE_CHANGED_EVENT_VERSION = 1 as BusinessFactVersion<1>;

export type UserLifecycleRoleCode = 'IT_ADMIN' | 'OPERATOR' | 'TECHNICIAN';

export type UserLifecycleChangedStatus = 'ACTIVE' | 'INACTIVE' | 'DELETED';

export type UserLifecycleChangedReason =
  'created' | 'updated' | 'role_changed' | 'status_changed' | 'deleted';

export interface UserLifecycleChangedPayload {
  readonly user_id: string;
  readonly email: string;
  readonly username: string;
  readonly display_name: string | null;
  readonly role: UserLifecycleRoleCode;
  readonly status: UserLifecycleChangedStatus;
  readonly reason: UserLifecycleChangedReason;
}

export type UserLifecycleChangedFact = BusinessFactEnvelope<
  UserLifecycleChangedPayload,
  typeof USER_LIFECYCLE_CHANGED_EVENT_TYPE,
  typeof USER_LIFECYCLE_CHANGED_EVENT_VERSION
>;

export function createUserLifecycleChangedFact(input: {
  readonly userId: string;
  readonly sequence: number;
  readonly email: string;
  readonly username: string;
  readonly displayName: string | null;
  readonly role: UserLifecycleRoleCode;
  readonly status: UserLifecycleChangedStatus;
  readonly reason: UserLifecycleChangedReason;
  readonly occurredAt: Date;
}): UserLifecycleChangedFact {
  return {
    event_id: randomUUID(),
    event_type: USER_LIFECYCLE_CHANGED_EVENT_TYPE,
    event_version: USER_LIFECYCLE_CHANGED_EVENT_VERSION,
    producer: 'iam',
    occurred_at: input.occurredAt.toISOString(),
    resource: {
      type: 'iam.user',
      id: input.userId,
      sequence: input.sequence,
    },
    payload: {
      user_id: input.userId,
      email: input.email,
      username: input.username,
      display_name: input.displayName,
      role: input.role,
      status: input.status,
      reason: input.reason,
    },
    context: {},
  };
}
