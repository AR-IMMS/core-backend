import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { EnvAndFileSecretProvider } from './env-file-secret.provider';

describe('EnvAndFileSecretProvider', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'core-secrets-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('resolves secrets with precedence <KEY>_FILE > SECRET_FILES_DIR > env', () => {
    const fileOverride = join(dir, 'override-token.txt');
    writeFileSync(fileOverride, 'from-key-file\r\n', 'utf8');
    writeFileSync(join(dir, 'TELEGRAM_BOT_TOKEN'), 'from-dir\n', 'utf8');
    writeFileSync(join(dir, 'MAIL_API_KEY'), 'mail-dir-secret\n', 'utf8');

    const config = new ConfigService({
      SECRET_PROVIDER_DRIVER: 'env',
      SECRET_FILES_DIR: dir,
      TELEGRAM_BOT_TOKEN_FILE: fileOverride,
      TELEGRAM_BOT_TOKEN: 'from-env',
      MAIL_API_KEY: 'mail-env',
      MONITORING_GRAFANA_WEBHOOK_TOKEN: 'grafana-from-env-token',
    });
    const provider = new EnvAndFileSecretProvider(config);

    expect(provider.getSecret('TELEGRAM_BOT_TOKEN')).toBe('from-key-file');
    expect(provider.describeSource('TELEGRAM_BOT_TOKEN')).toBe('env_file');

    expect(provider.getSecret('MAIL_API_KEY')).toBe('mail-dir-secret');
    expect(provider.describeSource('MAIL_API_KEY')).toBe('secret_dir');

    expect(provider.getSecret('MONITORING_GRAFANA_WEBHOOK_TOKEN')).toBe(
      'grafana-from-env-token',
    );
    expect(provider.describeSource('MONITORING_GRAFANA_WEBHOOK_TOKEN')).toBe(
      'env',
    );

    expect(provider.hasSecret('NON_EXISTENT_SECRET')).toBe(false);
    expect(provider.describeSource('NON_EXISTENT_SECRET')).toBe('missing');
    expect(() => provider.getRequiredSecret('NON_EXISTENT_SECRET')).toThrow(
      'Required secret "NON_EXISTENT_SECRET" is not configured.',
    );
  });

  it('fails closed for unconfigured vault driver', () => {
    const config = new ConfigService({ SECRET_PROVIDER_DRIVER: 'vault' });
    expect(() => new EnvAndFileSecretProvider(config)).toThrow(/vault/i);
  });

  it('rejects invalid secret key names', () => {
    const config = new ConfigService({ SECRET_PROVIDER_DRIVER: 'env' });
    const provider = new EnvAndFileSecretProvider(config);
    expect(provider.getSecret('../etc/passwd')).toBeUndefined();
    expect(provider.describeSource('../etc/passwd')).toBe('missing');
  });
});
