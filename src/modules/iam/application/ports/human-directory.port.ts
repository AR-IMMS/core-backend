import type { RoleCode } from '../../domain/role-permissions';
import type { UserStatus } from '../../domain/user';

/** Minimal internal IAM identity projection for an already scoped Core ID. */
export interface HumanDirectoryEntry {
  readonly userId: string;
  readonly username: string;
  readonly email: string;
  readonly displayName: string | null;
  readonly role: RoleCode;
  readonly status: UserStatus;
}

export interface HumanDirectoryPort {
  getIdentity(userId: string): Promise<HumanDirectoryEntry | null>;
  getIdentities?(
    userIds: readonly string[],
  ): Promise<readonly HumanDirectoryEntry[]>;
  listActiveByRoles(
    roles: readonly RoleCode[],
  ): Promise<readonly HumanDirectoryEntry[]>;
}

export const IAM_HUMAN_DIRECTORY_PORT = Symbol('IAM_HUMAN_DIRECTORY_PORT');
