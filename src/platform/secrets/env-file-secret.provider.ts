import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SecretProviderPort, SecretSource } from './secret-provider.port';

const VALID_SECRET_KEY = /^[A-Z][A-Z0-9_]*$/;

/**
 * Resolves secrets from (in precedence order):
 *   1. `<KEY>_FILE` path (from ConfigService or process.env)
 *   2. `<SECRET_FILES_DIR>/<KEY>` regular non-symlink file
 *   3. `<KEY>` from ConfigService
 *
 * Fails closed at construction if `SECRET_PROVIDER_DRIVER` is unsupported or
 * set to `vault` without a Vault adapter wired yet.
 */
@Injectable()
export class EnvAndFileSecretProvider implements SecretProviderPort {
  private readonly driver: string;
  private readonly secretDir?: string;

  constructor(private readonly config: ConfigService) {
    this.driver = (
      this.config.get<string>('SECRET_PROVIDER_DRIVER') ?? 'env'
    ).trim();
    if (this.driver === 'vault') {
      throw new Error(
        'SECRET_PROVIDER_DRIVER=vault is reserved for Vault integration and is not configured yet. Use "env" with *_FILE or SECRET_FILES_DIR (e.g. Vault Agent Injector mounts).',
      );
    }
    if (this.driver !== 'env') {
      throw new Error(
        `Unsupported SECRET_PROVIDER_DRIVER="${this.driver}". Expected "env" or "vault".`,
      );
    }
    const dir = this.config.get<string>('SECRET_FILES_DIR')?.trim();
    this.secretDir = dir ? resolve(dir) : undefined;
  }

  getSecret(key: string): string | undefined {
    const resolved = this.resolve(key);
    return resolved?.value;
  }

  getRequiredSecret(key: string): string {
    const value = this.getSecret(key);
    if (!value) {
      throw new Error(`Required secret "${key}" is not configured.`);
    }
    return value;
  }

  hasSecret(key: string): boolean {
    return this.getSecret(key) !== undefined;
  }

  describeSource(key: string): SecretSource {
    return this.resolve(key)?.source ?? 'missing';
  }

  private resolve(
    rawKey: string,
  ): { value: string; source: Exclude<SecretSource, 'missing'> } | undefined {
    const key = rawKey.trim();
    if (!VALID_SECRET_KEY.test(key)) {
      return undefined;
    }

    const filePath = this.config.get<string>(`${key}_FILE`)?.trim();
    if (filePath) {
      const val = readRegularSecretFile(filePath);
      if (val !== undefined) {
        return { value: val, source: 'env_file' };
      }
    }

    if (this.secretDir) {
      const candidate = resolve(join(this.secretDir, key));
      if (
        candidate.startsWith(this.secretDir + sep) &&
        candidate !== this.secretDir
      ) {
        const val = readRegularSecretFile(candidate);
        if (val !== undefined) {
          return { value: val, source: 'secret_dir' };
        }
      }
    }

    const direct = this.config.get<string>(key)?.trim();
    if (direct && direct.length > 0) {
      return { value: direct, source: 'env' };
    }
    return undefined;
  }
}

function readRegularSecretFile(filePath: string): string | undefined {
  try {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return undefined;
    }
    const raw = readFileSync(filePath, 'utf8').replace(/\r?\n$/, '');
    return raw.length > 0 ? raw : undefined;
  } catch {
    return undefined;
  }
}
