import { connect } from '@restatedev/restate-sdk-clients';

import { RestateClient } from '../restate-client';
import { restateConfigSchema } from '../restate.config';

jest.mock('@restatedev/restate-sdk-clients');

describe('RestateClient', () => {
  const config = restateConfigSchema.parse({
    ingressUrl: 'http://restate:8080',
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('initializes the client using the configured ingress URL', () => {
    new RestateClient(config);

    expect(connect).toHaveBeenCalledTimes(1);

    expect(connect).toHaveBeenCalledWith({
      url: config.ingressUrl,
    });
  });

  it('reuses the configured ingress client', () => {
    const client = new RestateClient(config);

    expect(client.getIngress()).toBe(client.getIngress());

    expect(connect).toHaveBeenCalledTimes(1);
  });
});
