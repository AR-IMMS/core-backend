import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'node:fs';
import { FLEET_INVITATION_PORT } from '../../application/ports/fleet/fleet-invitation.port';
import { FLEET_INSTALLATION_PORT } from '../../application/ports/fleet/fleet-installation.port';
import { FLEET_NODE_ENROLLMENT_GATE_PORT } from '../../application/ports/fleet/fleet-node-enrollment-gate.port';
import { FleetHttpClient } from './fleet-http-client';
import { FleetGrpcClient } from './fleet-grpc-client';
import { FleetInvitationHttpAdapter } from './fleet-invitation.http-adapter';
import { FleetInvitationGrpcAdapter } from './fleet-invitation.grpc-adapter';
import { FleetInstallationHttpAdapter } from './fleet-installation.http-adapter';
import { FleetInstallationGrpcAdapter } from './fleet-installation.grpc-adapter';
import { FleetNodeEnrollmentGateHttpAdapter } from './fleet-node-enrollment-gate.http-adapter';
import { FleetNodeEnrollmentGateGrpcAdapter } from './fleet-node-enrollment-gate.grpc-adapter';
import {
  DisabledFleetInvitationPort,
  DisabledFleetInstallationPort,
  DisabledFleetNodeEnrollmentGatePort,
} from './disabled-fleet-ports';

import { FLEET_INSTALLATION_LIST_PORT } from '../../application/queries/fleet-read.port';
import { FleetUnavailableError } from '../../application/ports/fleet/fleet-errors';

const FLEET_HTTP_CLIENT = Symbol('FLEET_HTTP_CLIENT');

@Module({
  providers: [
    {
      provide: FLEET_HTTP_CLIENT,
      useFactory: (config: ConfigService): FleetHttpClient | null => {
        if (!config.get<string>('FLEET_MANAGER_BASE_URL')) return null;
        return new FleetHttpClient({
          baseUrl: config.getOrThrow<string>('FLEET_MANAGER_BASE_URL'),
          clientCertificate: readFleetPem(
            config,
            'FLEET_CLIENT_CERTIFICATE',
            'FLEET_CLIENT_CERTIFICATE_FILE',
          ),
          clientKey: readFleetPem(
            config,
            'FLEET_CLIENT_KEY',
            'FLEET_CLIENT_KEY_FILE',
          ),
          caCertificate: readOptionalFleetPem(
            config,
            'FLEET_CA_CERTIFICATE',
            'FLEET_CA_CERTIFICATE_FILE',
          ),
          timeoutMs: config.getOrThrow<number>('FLEET_REQUEST_TIMEOUT_MS'),
          maxRetries: config.getOrThrow<number>('FLEET_MAX_RETRIES'),
          maxRetryDelayMs: config.getOrThrow<number>(
            'FLEET_MAX_RETRY_DELAY_MS',
          ),
          maxResponseBytes: 64 * 1024,
        });
      },
      inject: [ConfigService],
    },
    {
      provide: FleetGrpcClient,
      useFactory: (config: ConfigService): FleetGrpcClient | null => {
        const target = config.get<string>('FLEET_MANAGER_GRPC_TARGET');
        if (!target) return null;
        return new FleetGrpcClient({
          target,
          clientCertificate: readFleetPem(
            config,
            'FLEET_CLIENT_CERTIFICATE',
            'FLEET_CLIENT_CERTIFICATE_FILE',
          ),
          clientKey: readFleetPem(
            config,
            'FLEET_CLIENT_KEY',
            'FLEET_CLIENT_KEY_FILE',
          ),
          caCertificate: readOptionalFleetPem(
            config,
            'FLEET_CA_CERTIFICATE',
            'FLEET_CA_CERTIFICATE_FILE',
          ),
          timeoutMs: config.getOrThrow<number>('FLEET_REQUEST_TIMEOUT_MS'),
          maxRetries: config.getOrThrow<number>('FLEET_MAX_RETRIES'),
          maxRetryDelayMs: config.getOrThrow<number>(
            'FLEET_MAX_RETRY_DELAY_MS',
          ),
        });
      },
      inject: [ConfigService],
    },
    {
      provide: FLEET_INVITATION_PORT,
      useFactory: (
        grpcClient: FleetGrpcClient | null,
        httpClient: FleetHttpClient | null,
      ) =>
        grpcClient
          ? new FleetInvitationGrpcAdapter(grpcClient)
          : httpClient
            ? new FleetInvitationHttpAdapter(httpClient)
            : new DisabledFleetInvitationPort(),
      inject: [FleetGrpcClient, FLEET_HTTP_CLIENT],
    },
    {
      provide: FLEET_INSTALLATION_PORT,
      useFactory: (
        grpcClient: FleetGrpcClient | null,
        httpClient: FleetHttpClient | null,
      ) =>
        grpcClient
          ? new FleetInstallationGrpcAdapter(grpcClient)
          : httpClient
            ? new FleetInstallationHttpAdapter(httpClient)
            : new DisabledFleetInstallationPort(),
      inject: [FleetGrpcClient, FLEET_HTTP_CLIENT],
    },
    {
      provide: FLEET_INSTALLATION_LIST_PORT,
      useFactory: (
        grpcClient: FleetGrpcClient | null,
        httpClient: FleetHttpClient | null,
      ) =>
        grpcClient
          ? new FleetInstallationGrpcAdapter(grpcClient)
          : httpClient
            ? new FleetInstallationHttpAdapter(httpClient)
            : { list: () => Promise.reject(new FleetUnavailableError(false)) },
      inject: [FleetGrpcClient, FLEET_HTTP_CLIENT],
    },
    {
      provide: FLEET_NODE_ENROLLMENT_GATE_PORT,
      useFactory: (
        grpcClient: FleetGrpcClient | null,
        httpClient: FleetHttpClient | null,
      ) =>
        grpcClient
          ? new FleetNodeEnrollmentGateGrpcAdapter(grpcClient)
          : httpClient
            ? new FleetNodeEnrollmentGateHttpAdapter(httpClient)
            : new DisabledFleetNodeEnrollmentGatePort(),
      inject: [FleetGrpcClient, FLEET_HTTP_CLIENT],
    },
  ],
  exports: [
    FLEET_INSTALLATION_LIST_PORT,
    FLEET_INVITATION_PORT,
    FLEET_INSTALLATION_PORT,
    FLEET_NODE_ENROLLMENT_GATE_PORT,
  ],
})
export class FleetManagerAdapterModule {}

function readFleetPem(
  config: ConfigService,
  inlineName: string,
  fileName: string,
): string {
  const filePath = config.get<string>(fileName);
  return filePath
    ? readFileSync(filePath, 'utf8')
    : config.getOrThrow<string>(inlineName);
}

function readOptionalFleetPem(
  config: ConfigService,
  inlineName: string,
  fileName: string,
): string | undefined {
  const filePath = config.get<string>(fileName);
  return filePath
    ? readFileSync(filePath, 'utf8')
    : config.get<string>(inlineName);
}
