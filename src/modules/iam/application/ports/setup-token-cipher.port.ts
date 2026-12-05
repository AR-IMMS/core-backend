import type { EncryptedSetupToken } from './user-setup-token-store.port';

export interface SetupTokenCipherPort {
  encrypt(rawToken: string): EncryptedSetupToken;
  decrypt(encrypted: EncryptedSetupToken): string;
}

export const IAM_SETUP_TOKEN_CIPHER = Symbol('IAM_SETUP_TOKEN_CIPHER');
