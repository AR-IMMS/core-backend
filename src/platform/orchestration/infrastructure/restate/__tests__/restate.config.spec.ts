import { restateConfigSchema } from '../restate.config';

describe('RestateConfig', () => {
  const base = {
    ingressUrl: 'http://restate:8080',
  };

  it('uses secure defaults', () => {
    const config = restateConfigSchema.parse(base);

    expect(config.hostEnabled).toBe(false);
    expect(config.allowUnsignedRequests).toBe(false);
    expect(config.hostAddress).toBe('127.0.0.1');
    expect(config.hostPort).toBe(9080);
  });

  it('rejects unsupported ingress protocols', () => {
    const result = restateConfigSchema.safeParse({
      ingressUrl: 'ftp://restate:8080',
    });

    expect(result.success).toBe(false);
  });

  it('rejects invalid host ports', () => {
    const result = restateConfigSchema.safeParse({
      ...base,
      hostPort: 65536,
    });

    expect(result.success).toBe(false);
  });

  it('rejects non-positive shutdown timeouts', () => {
    const result = restateConfigSchema.safeParse({
      ...base,
      shutdownTimeoutMs: 0,
    });

    expect(result.success).toBe(false);
  });

  it('requires identity keys for an enabled secure host', () => {
    const result = restateConfigSchema.safeParse({
      ...base,
      hostEnabled: true,
    });

    expect(result.success).toBe(false);
  });

  it('rejects malformed identity keys', () => {
    const result = restateConfigSchema.safeParse({
      ...base,
      hostEnabled: true,
      identityKeys: ['invalid-key'],
    });

    expect(result.success).toBe(false);
  });

  it('allows explicitly enabled unsigned development mode', () => {
    const config = restateConfigSchema.parse({
      ...base,
      hostEnabled: true,
      allowUnsignedRequests: true,
    });

    expect(config.hostEnabled).toBe(true);
  });
});
