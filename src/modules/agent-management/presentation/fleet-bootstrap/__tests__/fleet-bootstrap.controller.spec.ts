import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  HTTP_ROUTE_POLICY_METADATA,
  type HttpRoutePolicy,
} from '@platform/http/api';
import { FleetBootstrapController } from '../fleet-bootstrap.controller';

const SAMPLE_CERT = [
  '-----BEGIN CERTIFICATE-----',
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsamplepubliccertdata',
  '-----END CERTIFICATE-----',
].join('\n');

const SAMPLE_PRIVATE_KEY = [
  ['-----BEGIN EC PRIVATE', 'KEY-----'].join(' '),
  'FakeNonSecretTestFixtureMaterialOnly',
  ['-----END EC PRIVATE', 'KEY-----'].join(' '),
].join('\n');

function createMockConfig(
  values: Record<string, string | undefined>,
): ConfigService {
  return {
    get: <T>(key: string): T | undefined => values[key] as T | undefined,
  } as unknown as ConfigService;
}

describe('FleetBootstrapController', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'fleet-bootstrap-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  test('marks controller routes as intentionally public', () => {
    const policy = Reflect.getMetadata(
      HTTP_ROUTE_POLICY_METADATA,
      FleetBootstrapController,
    ) as HttpRoutePolicy;

    expect(policy).toEqual({ kind: 'public' });
  });

  test('serves public Fleet and Ingress Root CA PEM files with cache headers', () => {
    const fleetCaPath = join(tempDir, 'fleet-root.crt');
    const ingressCaPath = join(tempDir, 'ingress-root.crt');
    writeFileSync(fleetCaPath, `${SAMPLE_CERT}\r\n`);
    writeFileSync(ingressCaPath, SAMPLE_CERT);

    const controller = new FleetBootstrapController(
      createMockConfig({
        FLEET_CA_CERTIFICATE_FILE: fleetCaPath,
        INGRESS_CA_CERTIFICATE_FILE: ingressCaPath,
      }),
    );

    const setHeader = jest.fn();
    const response = { setHeader } as unknown as ServerResponse;

    expect(controller.getFleetCaCertificate(response)).toBe(`${SAMPLE_CERT}\n`);
    expect(setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'application/x-pem-file; charset=utf-8',
    );
    expect(setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'public, max-age=3600',
    );

    setHeader.mockClear();
    expect(controller.getIngressCaCertificate(response)).toBe(
      `${SAMPLE_CERT}\n`,
    );
    expect(setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'application/x-pem-file; charset=utf-8',
    );
  });

  test('returns 404 when a CA certificate is unconfigured or file is missing', () => {
    const controller = new FleetBootstrapController(
      createMockConfig({
        INGRESS_CA_CERTIFICATE_FILE: join(tempDir, 'missing.crt'),
      }),
    );
    const response = { setHeader: jest.fn() } as unknown as ServerResponse;

    expect(() => controller.getFleetCaCertificate(response)).toThrow(
      NotFoundException,
    );
    expect(() => controller.getIngressCaCertificate(response)).toThrow(
      NotFoundException,
    );
  });

  test('refuses to serve files containing private key material', () => {
    const badPath = join(tempDir, 'leaked.key');
    writeFileSync(badPath, `${SAMPLE_CERT}\n${SAMPLE_PRIVATE_KEY}\n`);

    const controller = new FleetBootstrapController(
      createMockConfig({
        FLEET_CA_CERTIFICATE_FILE: badPath,
      }),
    );
    const response = { setHeader: jest.fn() } as unknown as ServerResponse;

    expect(() => controller.getFleetCaCertificate(response)).toThrow(
      ServiceUnavailableException,
    );
  });

  test('renders Windows install.ps1 and Linux install.sh using forwarded Core origin', () => {
    const controller = new FleetBootstrapController(
      createMockConfig({
        FLEET_BOOTSTRAP_PUBLIC_ORIGIN:
          'https://ar-imms-ovh-sg-01.tailfd1840.ts.net:28081',
        FLEET_BOOTSTRAP_OPAMP_ENDPOINT:
          'wss://ar-imms-ovh-sg-01.tailfd1840.ts.net:28082/v1/opamp',
        FLEET_BOOTSTRAP_OTLP_ENDPOINT:
          'https://ar-imms-ovh-sg-01.tailfd1840.ts.net:14319',
        FLEET_BOOTSTRAP_AGENT_VERSION: 'v0.2.1',
        FLEET_BOOTSTRAP_AGENT_REPO: 'AR-IMMS/telemetry-agent',
        FLEET_BOOTSTRAP_DEFAULT_ENV: 'prod',
      }),
    );
    const setHeader = jest.fn();
    const response = { setHeader } as unknown as ServerResponse;
    const request = {
      protocol: 'http',
      headers: {
        host: 'ar-imms-ovh-sg-01.tailfd1840.ts.net',
        'x-forwarded-proto': 'https',
      },
    };

    const ps1 = controller.getWindowsInstaller(request, response);
    expect(ps1).toContain(
      'https://github.com/AR-IMMS/telemetry-agent/releases/download/v0.2.1',
    );
    expect(ps1).toContain(
      "$coreOrigin = 'https://ar-imms-ovh-sg-01.tailfd1840.ts.net'",
    );
    expect(ps1).toContain('$coreOrigin/api/v1/fleet/bootstrap/ca/fleet.crt');
    expect(ps1).toContain('$coreOrigin/api/v1/fleet/bootstrap/ca/ingress.crt');
    expect(ps1).toContain('Get-FileHash -Path $agentctlPath -Algorithm SHA256');
    expect(ps1).toContain('--opamp-credential-source fleet');
    expect(ps1).toContain('--provision-supervisor');
    expect(ps1).not.toContain('exit $LASTEXITCODE');
    expect(ps1).toContain('throw "agentctl install failed');
    expect(ps1).toContain('throw "agentctl enroll failed');
    expect(setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'text/plain; charset=utf-8',
    );
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');

    setHeader.mockClear();
    const sh = controller.getLinuxInstaller(request, response);
    expect(sh).not.toContain('\r\n');
    expect(sh).toContain('#!/usr/bin/env bash');
    expect(sh).toContain('--opamp-credential-source fleet');
    expect(sh).toContain('sha256sum -c -');
    expect(sh).toContain('https://ar-imms-ovh-sg-01.tailfd1840.ts.net:14319');
    expect(setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'text/x-shellscript; charset=utf-8',
    );
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  test('defaults agentVersion to v0.2.3 and detects amd64/arm64 dynamically', () => {
    const controller = new FleetBootstrapController(
      createMockConfig({
        FLEET_BOOTSTRAP_PUBLIC_ORIGIN: 'https://fleet.example.com:28081',
        FLEET_BOOTSTRAP_OPAMP_ENDPOINT:
          'wss://fleet.example.com:28082/v1/opamp',
        FLEET_BOOTSTRAP_OTLP_ENDPOINT: 'https://otlp.example.com:14319',
      }),
    );
    const response = { setHeader: jest.fn() } as unknown as ServerResponse;
    const ps1 = controller.getWindowsInstaller(
      { headers: { host: 'core.example.com' } },
      response,
    );
    expect(ps1).toContain(
      'https://github.com/AR-IMMS/telemetry-agent/releases/download/v0.2.3',
    );
    expect(ps1).toContain("'Arm64' { $arch = 'arm64' }");
    expect(ps1).toContain('$env:AR_IMMS_ARTIFACT_BASE_URL');

    const sh = controller.getLinuxInstaller(
      { headers: { host: 'core.example.com' } },
      response,
    );
    expect(sh).toContain('aarch64|arm64) ARCH="arm64" ;;');
    expect(sh).toContain('AR_IMMS_ARTIFACT_BASE_URL');
  });

  test('uses FLEET_BOOTSTRAP_ARTIFACT_BASE_URL for air-gapped mirrors', () => {
    const controller = new FleetBootstrapController(
      createMockConfig({
        FLEET_BOOTSTRAP_PUBLIC_ORIGIN: 'https://fleet.internal:28081',
        FLEET_BOOTSTRAP_OPAMP_ENDPOINT: 'wss://fleet.internal:28082/v1/opamp',
        FLEET_BOOTSTRAP_OTLP_ENDPOINT: 'https://otlp.internal:14319',
        FLEET_BOOTSTRAP_ARTIFACT_BASE_URL:
          'https://mirror.internal/ar-imms/v0.2.3/',
      }),
    );
    const response = { setHeader: jest.fn() } as unknown as ServerResponse;
    const ps1 = controller.getWindowsInstaller(
      { headers: { host: 'core.internal' } },
      response,
    );
    expect(ps1).toContain(
      "$defaultReleaseBase = 'https://mirror.internal/ar-imms/v0.2.3'",
    );
    const sh = controller.getLinuxInstaller(
      { headers: { host: 'core.internal' } },
      response,
    );
    expect(sh).toContain(
      "DEFAULT_RELEASE_BASE='https://mirror.internal/ar-imms/v0.2.3'",
    );
  });

  test('returns 503 when bootstrap installer endpoints are not configured', () => {
    const controller = new FleetBootstrapController(createMockConfig({}));
    const response = { setHeader: jest.fn() } as unknown as ServerResponse;

    expect(() =>
      controller.getWindowsInstaller(
        { headers: { host: 'localhost:8080' } },
        response,
      ),
    ).toThrow(ServiceUnavailableException);
  });
});
