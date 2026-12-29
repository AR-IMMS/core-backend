import { Global, Module } from '@nestjs/common';
import { PlatformConfigModule } from '@platform/config';
import { EnvAndFileSecretProvider } from './env-file-secret.provider';
import { SECRET_PROVIDER_PORT } from './secret-provider.port';

@Global()
@Module({
  imports: [PlatformConfigModule],
  providers: [
    EnvAndFileSecretProvider,
    {
      provide: SECRET_PROVIDER_PORT,
      useExisting: EnvAndFileSecretProvider,
    },
  ],
  exports: [SECRET_PROVIDER_PORT, EnvAndFileSecretProvider],
})
export class PlatformSecretsModule {}
