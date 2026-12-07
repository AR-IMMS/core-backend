import {
  BindingListDto,
  InstallationListDto,
  InstallationParamsDto,
} from '../fleet-query.dto';

const VALID_UUID = '11111111-aaaa-4111-8111-111111111111';
const UPPERCASE_UUID = '11111111-AAAA-4111-8111-111111111111';

describe('Fleet query and path DTOs', () => {
  it('accepts canonical lowercase UUIDs for agent/installation fields', () => {
    expect(
      InstallationParamsDto.schema.safeParse({ installationId: VALID_UUID })
        .success,
    ).toBe(true);
    expect(
      InstallationListDto.schema.safeParse({ cursor: VALID_UUID }).success,
    ).toBe(true);
    expect(
      BindingListDto.schema.safeParse({ installation_id: VALID_UUID }).success,
    ).toBe(true);
  });

  it.each(['missing', 'invalid', UPPERCASE_UUID, ` ${VALID_UUID} `])(
    'rejects non-canonical installationId/cursor %p',
    (bad) => {
      expect(
        InstallationParamsDto.schema.safeParse({ installationId: bad }).success,
      ).toBe(false);
      expect(
        InstallationListDto.schema.safeParse({ cursor: bad }).success,
      ).toBe(false);
      expect(
        BindingListDto.schema.safeParse({ installation_id: bad }).success,
      ).toBe(false);
    },
  );
});
