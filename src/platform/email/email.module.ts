import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformConfigModule } from '@platform/config';
import {
  PlatformSecretsModule,
  SECRET_PROVIDER_PORT,
  type SecretProviderPort,
} from '@platform/secrets';
import { MAIL_TRANSPORT_PORT } from './application/ports/mail-transport.port';
import { DisabledMailTransportAdapter } from './infrastructure/disabled-mail-transport.adapter';
import { ResendMailTransportAdapter } from './infrastructure/resend-mail-transport.adapter';
import { SmtpMailTransportAdapter } from './infrastructure/smtp-mail-transport.adapter';

/** Provider-neutral outbound mail transports selected from runtime configuration. */
@Module({
  imports: [PlatformConfigModule, PlatformSecretsModule],
  providers: [
    {
      provide: MAIL_TRANSPORT_PORT,
      useFactory: (config: ConfigService, secrets: SecretProviderPort) => {
        const driver = config.get<string>('MAIL_DRIVER', 'disabled');
        const from = config.get<string>('MAIL_FROM', '');
        const timeoutMs = config.get<number>('MAIL_TIMEOUT_MS', 10_000);
        if (driver === 'smtp') {
          return new SmtpMailTransportAdapter({
            host: config.getOrThrow<string>('MAIL_SMTP_HOST'),
            port: config.get<number>('MAIL_SMTP_PORT', 587),
            secure:
              config.get<boolean>('MAIL_SMTP_SECURE') ??
              config.get<number>('MAIL_SMTP_PORT', 587) === 465,
            ...(config.get<string>('MAIL_SMTP_USER') === undefined
              ? {}
              : {
                  username: config.getOrThrow<string>('MAIL_SMTP_USER'),
                  password: secrets.getRequiredSecret('MAIL_SMTP_PASSWORD'),
                }),
            from,
            timeoutMs,
          });
        }
        if (driver === 'resend') {
          return new ResendMailTransportAdapter({
            apiKey: secrets.getRequiredSecret('MAIL_API_KEY'),
            from,
            timeoutMs,
          });
        }
        return new DisabledMailTransportAdapter();
      },
      inject: [ConfigService, SECRET_PROVIDER_PORT],
    },
  ],
  exports: [MAIL_TRANSPORT_PORT],
})
export class EmailModule {}
