import { NestFactory } from '@nestjs/core';
import { CoreModule } from '../core.module';
import { TicketIdentitySyncService } from '@modules/ticket/application/ticket-identity-sync.service';

async function main(): Promise<void> {
  process.env.RESTATE_HOST_ENABLED = 'false';

  if (process.env.TICKET_API_ENABLED !== 'true') {
    throw new Error(
      'TICKET_API_ENABLED=true is required to backfill Ticket identities',
    );
  }

  const app = await NestFactory.createApplicationContext(CoreModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const sync = app.get(TicketIdentitySyncService);
    const summary = await sync.backfillEligibleUsers();
    console.log(JSON.stringify(summary));
    if (summary.failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : String(error);

  console.error(`Ticket identity backfill command failed:\n${message}`);
  process.exitCode = 1;
});
