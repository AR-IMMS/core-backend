import {
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';

import { RestateHost } from './infrastructure/restate/restate-host';

/**
 * Coordinates the Restate host with the NestJS
 * application lifecycle.
 */
@Injectable()
export class OrchestrationLifecycle
  implements OnApplicationBootstrap, OnModuleDestroy
{
  constructor(private readonly host: RestateHost) {}

  /**
   * Starts the host after application initialization.
   */
  async onApplicationBootstrap(): Promise<void> {
    await this.host.start();
  }

  /**
   * Drains the host during the early shutdown phase.
   */
  async onModuleDestroy(): Promise<void> {
    await this.host.shutdown();
  }
}
