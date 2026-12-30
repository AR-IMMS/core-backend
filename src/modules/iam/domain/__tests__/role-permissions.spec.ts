import {
  PermissionCode,
  resolveEffectivePermissions,
  RoleCode,
} from '../role-permissions';

describe('IAM role permissions', () => {
  /** It gives IT Admin every explicitly catalogued permission. */
  test('resolves IT_ADMIN to the full fixed permission catalog', () => {
    expect(resolveEffectivePermissions('IT_ADMIN')).toEqual([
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
    ]);
  });

  /** It keeps the Operator baseline aligned with the approved role matrix. */
  test('resolves OPERATOR to its fixed baseline and additive grants', () => {
    expect(
      resolveEffectivePermissions('OPERATOR', ['maintenance:execute']),
    ).toEqual([
      'asset:read',
      'fleet:read',
      'fleet:ops:execute',
      'monitoring:read',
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
      'maintenance:verify',
      'scheduling:read',
      'scheduling:manage',
      'maintenance:execute',
    ]);
  });

  /** It keeps Technician capabilities limited to its approved field-work baseline. */
  test('resolves TECHNICIAN to its fixed baseline', () => {
    expect(resolveEffectivePermissions('TECHNICIAN')).toEqual([
      'asset:read',
      'fleet:read',
      'monitoring:read',
      'incident:read',
      'ticket:read',
      'ticket:work',
      'maintenance:read',
      'maintenance:execute',
      'scheduling:read',
    ]);
  });

  /** It allows OPERATOR to receive scheduling:override only as an explicit additive grant. */
  test('allows OPERATOR to receive scheduling:override as an additive grant', () => {
    expect(resolveEffectivePermissions('OPERATOR')).not.toContain(
      'scheduling:override',
    );
    expect(
      resolveEffectivePermissions('OPERATOR', ['scheduling:override']),
    ).toContain('scheduling:override');
  });

  /** It rejects values outside the fixed permission catalog, including wildcards. */
  test.each(['custom:permission', '*'])(
    'rejects unknown permission %s',
    (permission) => {
      expect(() =>
        resolveEffectivePermissions('OPERATOR', [permission as PermissionCode]),
      ).toThrow();
    },
  );

  /** It rejects duplicate and role-baseline duplicate additional grants. */
  test.each([
    [
      'duplicate additional grant',
      ['maintenance:execute', 'maintenance:execute'],
    ],
    ['baseline duplicate grant', ['ticket:read']],
  ])('rejects a %s', (_reason, permissions) => {
    expect(() =>
      resolveEffectivePermissions('OPERATOR', permissions as PermissionCode[]),
    ).toThrow();
  });

  /** It prevents non-admin users from receiving IAM privilege-management grants. */
  test.each(['user:manage', 'user:grant'] as const)(
    'rejects additional %s for non-admin roles',
    (permission) => {
      expect(() =>
        resolveEffectivePermissions('OPERATOR', [permission]),
      ).toThrow();
    },
  );

  /** It limits role codes to the three system-defined human roles. */
  test('rejects an unsupported role code', () => {
    expect(() => resolveEffectivePermissions('AGENT' as RoleCode)).toThrow();
  });
});
