import {
  CaptureSnapshotBodyDto,
  ComposeRevisionBodyDto,
  CreateConfigurationBodyDto,
  CreateConfigurationRevisionBodyDto,
  CreateDeploymentBodyDto,
  CreatePolicyBodyDto,
  CreateRevisionBodyDto,
  GetDiagnosticsQueryDto,
  ListConfigurationsQueryDto,
  ListDeploymentTargetsQueryDto,
  ListDeploymentsQueryDto,
  PreviewProcessorBodyDto,
  UpdateConfigurationBodyDto,
  UpdatePolicyBodyDto,
  ValidateConfigBodyDto,
} from '../fleet-management.dto';

const REVISION_ID = '00000000-0000-4000-8000-000000000001';
const AGENT_ID = '00000000-0000-4000-8000-000000000002';

function makeSelector(count: number): Record<string, string> {
  const selector: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    selector[`k${i}`] = `v${i}`;
  }
  return selector;
}

describe('fleet-management.dto bounds alignment', () => {
  it('enforces 256KB UTF-8 raw_yaml, 1..128 Unicode-rune optional name, and 256-rune description on CreateRevisionBodyDto', () => {
    expect(
      CreateRevisionBodyDto.schema.safeParse({
        raw_yaml: 'a'.repeat(256 * 1024),
        name: `  ${'😀'.repeat(128)}  `,
        description: `  ${'😀'.repeat(256)}  `,
      }).success,
    ).toBe(true);

    expect(
      CreateRevisionBodyDto.schema.safeParse({
        raw_yaml: 'receivers: {}',
      }).success,
    ).toBe(true);

    expect(
      CreateRevisionBodyDto.schema.safeParse({
        raw_yaml: 'receivers: {}',
        name: '',
      }).success,
    ).toBe(false);

    expect(
      CreateRevisionBodyDto.schema.safeParse({
        raw_yaml: 'receivers: {}',
        name: '   ',
      }).success,
    ).toBe(false);

    expect(
      CreateRevisionBodyDto.schema.safeParse({
        raw_yaml: 'receivers: {}',
        name: '😀'.repeat(129),
      }).success,
    ).toBe(false);

    expect(
      CreateRevisionBodyDto.schema.safeParse({
        raw_yaml: '   \n\t  ',
      }).success,
    ).toBe(false);

    // 200,000 2-byte UTF-8 chars = 400,000 bytes > 262,144 bytes
    expect(
      CreateRevisionBodyDto.schema.safeParse({
        raw_yaml: 'é'.repeat(200_000),
      }).success,
    ).toBe(false);

    expect(
      CreateRevisionBodyDto.schema.safeParse({
        raw_yaml: 'receivers: {}',
        description: '😀'.repeat(257),
      }).success,
    ).toBe(false);
  });

  it('enforces 256KB UTF-8 non-whitespace raw_yaml on ValidateConfigBodyDto', () => {
    expect(
      ValidateConfigBodyDto.schema.safeParse({
        raw_yaml: 'a'.repeat(256 * 1024),
      }).success,
    ).toBe(true);

    expect(
      ValidateConfigBodyDto.schema.safeParse({
        raw_yaml: '   ',
      }).success,
    ).toBe(false);

    expect(
      ValidateConfigBodyDto.schema.safeParse({
        raw_yaml: 'é'.repeat(200_000),
      }).success,
    ).toBe(false);
  });

  it('enforces 256KB composer_json (string and object), 1..128-rune optional name, and 256-rune description on ComposeRevisionBodyDto', () => {
    expect(
      ComposeRevisionBodyDto.schema.safeParse({
        composer_json: 'a'.repeat(256 * 1024),
        name: '  linux-prod-v1  ',
        description: 'd'.repeat(256),
      }).success,
    ).toBe(true);

    expect(
      ComposeRevisionBodyDto.schema.safeParse({
        composer_json: {},
        name: '   ',
      }).success,
    ).toBe(false);

    expect(
      ComposeRevisionBodyDto.schema.safeParse({
        composer_json: {},
        name: 'n'.repeat(129),
      }).success,
    ).toBe(false);

    expect(
      ComposeRevisionBodyDto.schema.safeParse({
        composer_json: 'a'.repeat(256 * 1024 + 1),
      }).success,
    ).toBe(false);

    expect(
      ComposeRevisionBodyDto.schema.safeParse({
        composer_json: { payload: 'x'.repeat(256 * 1024) },
      }).success,
    ).toBe(false);

    expect(
      ComposeRevisionBodyDto.schema.safeParse({
        composer_json: {},
        description: 'd'.repeat(257),
      }).success,
    ).toBe(false);
  });

  it('enforces 10,000 target_agent_ids/wave_size and non-empty targets or target_query on CreateDeploymentBodyDto', () => {
    expect(
      CreateDeploymentBodyDto.schema.safeParse({
        revision_id: REVISION_ID,
        target_agent_ids: Array.from({ length: 10_000 }, () => AGENT_ID),
        wave_size: 10_000,
      }).success,
    ).toBe(true);

    expect(
      CreateDeploymentBodyDto.schema.safeParse({
        revision_id: REVISION_ID,
        target_agent_ids: [],
        target_query: 'env=prod',
      }).success,
    ).toBe(true);

    expect(
      CreateDeploymentBodyDto.schema.safeParse({
        revision_id: REVISION_ID,
        target_agent_ids: [],
        target_query: '   ',
      }).success,
    ).toBe(false);

    expect(
      CreateDeploymentBodyDto.schema.safeParse({
        revision_id: REVISION_ID,
        target_agent_ids: [],
      }).success,
    ).toBe(false);

    expect(
      CreateDeploymentBodyDto.schema.safeParse({
        revision_id: REVISION_ID,
        target_agent_ids: Array.from({ length: 10_001 }, () => AGENT_ID),
      }).success,
    ).toBe(false);

    expect(
      CreateDeploymentBodyDto.schema.safeParse({
        revision_id: REVISION_ID,
        target_agent_ids: [AGENT_ID],
        wave_size: 10_001,
      }).success,
    ).toBe(false);
  });

  it('treats empty wave_index query param as omitted instead of 0', () => {
    const parsed = ListDeploymentTargetsQueryDto.schema.safeParse({
      wave_index: '',
      limit: '',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.wave_index).toBeUndefined();
      expect(parsed.data.limit).toBeUndefined();
    }
  });

  it('enforces selector entry bounds and non-empty selector/CEL on policy DTOs', () => {
    expect(
      CreatePolicyBodyDto.schema.safeParse({
        name: 'policy-ok',
        selector: makeSelector(16),
        desired_revision_id: REVISION_ID,
      }).success,
    ).toBe(true);

    expect(
      CreatePolicyBodyDto.schema.safeParse({
        name: 'policy-cel-ok',
        selector_cel: 'os == "linux"',
        desired_revision_id: REVISION_ID,
      }).success,
    ).toBe(true);

    expect(
      CreatePolicyBodyDto.schema.safeParse({
        name: 'policy-empty',
        desired_revision_id: REVISION_ID,
      }).success,
    ).toBe(false);

    expect(
      CreatePolicyBodyDto.schema.safeParse({
        name: 'policy-too-many',
        selector: makeSelector(17),
        desired_revision_id: REVISION_ID,
      }).success,
    ).toBe(false);

    expect(
      CreatePolicyBodyDto.schema.safeParse({
        name: 'policy-key-too-long',
        selector: { ['k'.repeat(65)]: 'v' },
        desired_revision_id: REVISION_ID,
      }).success,
    ).toBe(false);

    expect(
      CreatePolicyBodyDto.schema.safeParse({
        name: 'policy-value-too-long',
        selector: { env: 'v'.repeat(257) },
        desired_revision_id: REVISION_ID,
      }).success,
    ).toBe(false);

    expect(
      CreatePolicyBodyDto.schema.safeParse({
        name: 'policy-blank-entry',
        selector: { env: '   ' },
        desired_revision_id: REVISION_ID,
      }).success,
    ).toBe(false);

    expect(
      UpdatePolicyBodyDto.schema.safeParse({
        selector: makeSelector(16),
      }).success,
    ).toBe(true);

    expect(
      UpdatePolicyBodyDto.schema.safeParse({
        selector_cel: '   ',
      }).success,
    ).toBe(false);

    expect(
      UpdatePolicyBodyDto.schema.safeParse({
        selector: makeSelector(17),
      }).success,
    ).toBe(false);
  });

  it('enforces max_items <= 20 and timeout_ms <= 10000 on CaptureSnapshotBodyDto', () => {
    expect(
      CaptureSnapshotBodyDto.schema.safeParse({
        max_items: 20,
        timeout_ms: 10_000,
      }).success,
    ).toBe(true);

    expect(
      CaptureSnapshotBodyDto.schema.safeParse({
        max_items: 21,
      }).success,
    ).toBe(false);

    expect(
      CaptureSnapshotBodyDto.schema.safeParse({
        timeout_ms: 10_001,
      }).success,
    ).toBe(false);
  });

  it('enforces snapshot_items 1..20, valid JSON, <=128KB total, and draft_processor_yaml <= 64KB UTF-8 on PreviewProcessorBodyDto', () => {
    expect(
      PreviewProcessorBodyDto.schema.safeParse({
        snapshot_items: Array.from({ length: 20 }, (_, i) => ({ i })),
        draft_processor_yaml: 'a'.repeat(64 * 1024),
      }).success,
    ).toBe(true);

    expect(
      PreviewProcessorBodyDto.schema.safeParse({
        snapshot_items: [],
        draft_processor_yaml: 'processors: {}',
      }).success,
    ).toBe(false);

    expect(
      PreviewProcessorBodyDto.schema.safeParse({
        snapshot_items: Array.from({ length: 21 }, (_, i) => ({ i })),
        draft_processor_yaml: 'processors: {}',
      }).success,
    ).toBe(false);

    expect(
      PreviewProcessorBodyDto.schema.safeParse({
        snapshot_items: ['not-json'],
        draft_processor_yaml: 'processors: {}',
      }).success,
    ).toBe(false);

    expect(
      PreviewProcessorBodyDto.schema.safeParse({
        snapshot_items: [{ data: 'x'.repeat(128 * 1024) }],
        draft_processor_yaml: 'processors: {}',
      }).success,
    ).toBe(false);

    expect(
      PreviewProcessorBodyDto.schema.safeParse({
        snapshot_items: [{}],
        draft_processor_yaml: 'é'.repeat(40_000),
      }).success,
    ).toBe(false);
  });

  it('enforces max_log_lines <= 200 and timeout_ms <= 10000 on GetDiagnosticsQueryDto', () => {
    expect(
      GetDiagnosticsQueryDto.schema.safeParse({
        max_log_lines: '200',
        timeout_ms: '10000',
      }).success,
    ).toBe(true);

    expect(
      GetDiagnosticsQueryDto.schema.safeParse({
        max_log_lines: '201',
      }).success,
    ).toBe(false);

    expect(
      GetDiagnosticsQueryDto.schema.safeParse({
        timeout_ms: '10001',
      }).success,
    ).toBe(false);
  });

  it('validates 2-tier Configuration DTOs (XOR raw_yaml/composer_json, platform, non-empty PATCH, deployment filters)', () => {
    expect(
      CreateConfigurationBodyDto.schema.safeParse({
        name: 'linux-base',
        platform: 'linux',
        raw_yaml: 'receivers:\n  otlp:\n',
      }).success,
    ).toBe(true);

    // Rejects both raw_yaml and composer_json
    expect(
      CreateConfigurationBodyDto.schema.safeParse({
        name: 'both',
        platform: 'linux',
        raw_yaml: 'receivers: {}',
        composer_json: {},
      }).success,
    ).toBe(false);

    // Rejects neither raw_yaml nor composer_json
    expect(
      CreateConfigurationBodyDto.schema.safeParse({
        name: 'neither',
        platform: 'windows',
      }).success,
    ).toBe(false);

    // Rejects unsupported platform
    expect(
      CreateConfigurationBodyDto.schema.safeParse({
        name: 'mac-base',
        platform: 'darwin',
        raw_yaml: 'receivers: {}',
      }).success,
    ).toBe(false);

    // PATCH requires at least one field; allows description: null
    expect(UpdateConfigurationBodyDto.schema.safeParse({}).success).toBe(false);
    expect(
      UpdateConfigurationBodyDto.schema.safeParse({ description: null })
        .success,
    ).toBe(true);

    // New revision XOR
    expect(
      CreateConfigurationRevisionBodyDto.schema.safeParse({
        raw_yaml: 'receivers: {}',
        change_note: 'updated',
      }).success,
    ).toBe(true);
    expect(
      CreateConfigurationRevisionBodyDto.schema.safeParse({
        change_note: 'missing content',
      }).success,
    ).toBe(false);

    expect(
      ListConfigurationsQueryDto.schema.safeParse({
        platform: 'windows',
        source: 'COMPOSER',
        search: 'event',
      }).success,
    ).toBe(true);

    expect(
      ListDeploymentsQueryDto.schema.safeParse({
        config_id: REVISION_ID,
        revision_id: AGENT_ID,
      }).success,
    ).toBe(true);
    expect(
      ListDeploymentsQueryDto.schema.safeParse({
        config_id: 'not-a-uuid',
      }).success,
    ).toBe(false);
  });
});
