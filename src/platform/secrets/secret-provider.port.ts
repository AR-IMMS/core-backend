export const SECRET_PROVIDER_PORT = Symbol('SECRET_PROVIDER_PORT');

export type SecretSource = 'env' | 'env_file' | 'secret_dir' | 'missing';

/**
 * Reusable secret resolution port for core-backend.
 * Implementations never log secret values.
 */
export interface SecretProviderPort {
  getSecret(key: string): string | undefined;
  getRequiredSecret(key: string): string;
  hasSecret(key: string): boolean;
  describeSource(key: string): SecretSource;
}
