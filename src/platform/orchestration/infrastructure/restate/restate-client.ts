import { Inject, Injectable } from '@nestjs/common';
import { connect } from '@restatedev/restate-sdk-clients';

import { RESTATE_CONFIG, type RestateConfig } from './restate.config';

/**
 * Provides a configured native Restate ingress client.
 *
 * Feature modules retain access to the SDK's typed
 * service, object, and workflow clients.
 */
@Injectable()
export class RestateClient {
  private readonly ingress: ReturnType<typeof connect>;

  constructor(
    @Inject(RESTATE_CONFIG)
    config: RestateConfig,
  ) {
    this.ingress = connect({
      url: config.ingressUrl,
    });
  }

  /**
   * Returns the shared ingress client.
   */
  getIngress(): ReturnType<typeof connect> {
    return this.ingress;
  }
}
