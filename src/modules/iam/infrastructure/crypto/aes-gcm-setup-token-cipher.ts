import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import type { SetupTokenCipherPort } from '../../application/ports/setup-token-cipher.port';
import type { EncryptedSetupToken } from '../../application/ports/user-setup-token-store.port';

/** Authenticated encryption for the short-lived token copy needed by the mail worker. */
export class AesGcmSetupTokenCipher implements SetupTokenCipherPort {
  private readonly key: Buffer | null;

  constructor(hexKey?: string) {
    if (hexKey === undefined || hexKey.length === 0) {
      this.key = null;
      return;
    }
    if (!/^[A-Fa-f0-9]{64}$/.test(hexKey)) {
      throw new Error('IAM_SETUP_TOKEN_ENCRYPTION_KEY must contain 32 bytes');
    }
    this.key = Buffer.from(hexKey, 'hex');
  }

  encrypt(rawToken: string): EncryptedSetupToken {
    if (!this.key) throw new Error('Setup token encryption is not configured');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(rawToken, 'utf8'),
      cipher.final(),
    ]);
    return {
      ciphertext: ciphertext.toString('base64url'),
      iv: iv.toString('base64url'),
      authTag: cipher.getAuthTag().toString('base64url'),
    };
  }

  decrypt(encrypted: EncryptedSetupToken): string {
    if (!this.key) throw new Error('Setup token encryption is not configured');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(encrypted.iv, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(encrypted.authTag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(encrypted.ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }
}
