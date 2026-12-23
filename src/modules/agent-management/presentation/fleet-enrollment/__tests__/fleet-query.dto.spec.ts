import {
  BindingListDto,
  BindingParamsDto,
  InstallationListDto,
  InstallationParamsDto,
  InvitationListDto,
} from '../fleet-query.dto';

const VALID_UUID = '11111111-aaaa-4111-8111-111111111111';
const UPPERCASE_UUID = '11111111-AAAA-4111-8111-111111111111';

describe('Fleet query and path DTOs', () => {
  it('accepts canonical lowercase UUIDs and public vocabulary filters', () => {
    expect(
      InstallationParamsDto.schema.safeParse({ agentId: VALID_UUID }).success,
    ).toBe(true);
    expect(
      InstallationListDto.schema.safeParse({
        cursor: VALID_UUID,
        trust_status: 'ACTIVE',
        search: 'host-1',
        connectivity: 'ONLINE',
        config_state: 'ERROR',
        os: 'linux',
        env: 'prod',
        managed_by: 'POLICY',
      }).success,
    ).toBe(true);
    expect(
      InvitationListDto.schema.safeParse({
        status: 'PENDING',
        node_id: VALID_UUID,
        target_agent_id: VALID_UUID,
        limit: 10,
      }).success,
    ).toBe(true);
    expect(
      BindingListDto.schema.safeParse({
        agent_id: VALID_UUID,
        association_status: 'REVOKED',
      }).success,
    ).toBe(true);
    expect(
      BindingParamsDto.schema.safeParse({ associationId: 'fleet:inv-1' })
        .success,
    ).toBe(true);
  });

  it.each(['missing', 'invalid', UPPERCASE_UUID, ` ${VALID_UUID} `])(
    'rejects non-canonical agentId/cursor %p',
    (bad) => {
      expect(
        InstallationParamsDto.schema.safeParse({ agentId: bad }).success,
      ).toBe(false);
      expect(
        InstallationListDto.schema.safeParse({ cursor: bad }).success,
      ).toBe(false);
      expect(BindingListDto.schema.safeParse({ agent_id: bad }).success).toBe(
        false,
      );
      expect(
        InvitationListDto.schema.safeParse({ target_agent_id: bad }).success,
      ).toBe(false);
    },
  );

  it('rejects removed legacy or unimplemented filter/path fields strictly', () => {
    expect(
      InstallationListDto.schema.safeParse({ status: 'ACTIVE' }).success,
    ).toBe(false);
    expect(
      InstallationListDto.schema.safeParse({ connectivity_status: 'ONLINE' })
        .success,
    ).toBe(false);
    expect(
      InstallationListDto.schema.safeParse({ managed_by: 'UNASSIGNED' })
        .success,
    ).toBe(false);
    expect(
      InstallationListDto.schema.safeParse({ health_status: 'HEALTHY' })
        .success,
    ).toBe(false);
    expect(
      InvitationListDto.schema.safeParse({ status: 'UNKNOWN' }).success,
    ).toBe(false);
    expect(
      BindingListDto.schema.safeParse({ installation_id: VALID_UUID }).success,
    ).toBe(false);
    expect(
      BindingListDto.schema.safeParse({ association_status: 'active' }).success,
    ).toBe(false);
    expect(
      BindingParamsDto.schema.safeParse({ associationId: 'inv-1' }).success,
    ).toBe(false);
  });
});
