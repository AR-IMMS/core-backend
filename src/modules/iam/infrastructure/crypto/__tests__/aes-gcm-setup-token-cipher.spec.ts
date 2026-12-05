import { AesGcmSetupTokenCipher } from '../aes-gcm-setup-token-cipher';

describe('AesGcmSetupTokenCipher', () => {
  test('round trips a token and uses a fresh IV for each encryption', () => {
    const cipher = new AesGcmSetupTokenCipher('a'.repeat(64));
    const first = cipher.encrypt('one-time-secret');
    const second = cipher.encrypt('one-time-secret');

    expect(cipher.decrypt(first)).toBe('one-time-secret');
    expect(first.iv).not.toBe(second.iv);
  });

  test('rejects a ciphertext modified after encryption', () => {
    const cipher = new AesGcmSetupTokenCipher('b'.repeat(64));
    const encrypted = cipher.encrypt('one-time-secret');
    const changedCiphertext = `${encrypted.ciphertext.startsWith('A') ? 'B' : 'A'}${encrypted.ciphertext.slice(1)}`;

    expect(() =>
      cipher.decrypt({ ...encrypted, ciphertext: changedCiphertext }),
    ).toThrow();
  });
});
