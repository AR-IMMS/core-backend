/** Fixed permission codes owned by IAM and shared through its public catalog contract. */
export const IAM_PERMISSION_CODES = [
  'user:read',
  'user:manage',
  'user:grant',
  'asset:read',
  'asset:manage',
  'agent:manage',
  'fleet:read',
  'fleet:config:write',
  'fleet:rollout:execute',
  'fleet:ops:execute',
  'fleet:policy:write',
  'monitoring:read',
  'monitoring:manage',
  'incident:read',
  'incident:investigate',
  'incident:manage',
  'ticket:read',
  'ticket:create',
  'ticket:manage',
  'ticket:work',
  'ticket:close',
  'maintenance:read',
  'maintenance:manage',
  'maintenance:execute',
  'maintenance:verify',
  'audit:read',
  'scheduling:read',
  'scheduling:manage',
  'scheduling:override',
] as const;

const permissionCodeSet: ReadonlySet<string> = new Set(IAM_PERMISSION_CODES);

/** Checks a permission code against IAM's authoritative fixed catalog. */
export function isIamPermissionCode(code: string): boolean {
  return permissionCodeSet.has(code);
}
