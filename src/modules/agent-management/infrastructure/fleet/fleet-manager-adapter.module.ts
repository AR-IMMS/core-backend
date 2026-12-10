import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'node:fs';
import { FLEET_INVITATION_PORT } from '../../application/ports/fleet/fleet-invitation.port';
import { FLEET_INSTALLATION_PORT } from '../../application/ports/fleet/fleet-installation.port';
import { FLEET_NODE_ENROLLMENT_GATE_PORT } from '../../application/ports/fleet/fleet-node-enrollment-gate.port';
import {
  FLEET_CONFIGURATION_PORT,
  type FleetConfigurationPort,
} from '../../application/ports/fleet/fleet-configuration.port';
import {
  FLEET_ROLLOUT_PORT,
  type FleetRolloutPort,
} from '../../application/ports/fleet/fleet-rollout.port';
import {
  FLEET_OPERATIONS_PORT,
  type FleetOperationsPort,
} from '../../application/ports/fleet/fleet-operations.port';
import {
  FLEET_RUNTIME_PORT,
  type FleetRuntimePort,
} from '../../application/ports/fleet/fleet-runtime.port';
import {
  FLEET_INVENTORY_SUMMARY_PORT,
  type FleetInventorySummaryPort,
} from '../../application/ports/fleet/fleet-inventory-summary.port';
import { FleetGrpcClient } from './fleet-grpc-client';
import { FleetInvitationGrpcAdapter } from './fleet-invitation.grpc-adapter';
import { FleetInstallationGrpcAdapter } from './fleet-installation.grpc-adapter';
import { FleetNodeEnrollmentGateGrpcAdapter } from './fleet-node-enrollment-gate.grpc-adapter';
import { FleetConfigurationGrpcAdapter } from './fleet-configuration.grpc-adapter';
import { FleetRolloutGrpcAdapter } from './fleet-rollout.grpc-adapter';
import { FleetOperationsGrpcAdapter } from './fleet-operations.grpc-adapter';
import { FleetRuntimeGrpcAdapter } from './fleet-runtime.grpc-adapter';
import { FleetInventorySummaryGrpcAdapter } from './fleet-inventory-summary.grpc-adapter';
import {
  DisabledFleetInvitationPort,
  DisabledFleetInstallationPort,
  DisabledFleetNodeEnrollmentGatePort,
  disabledFleetProxy,
} from './disabled-fleet-ports';
import { FLEET_INSTALLATION_LIST_PORT } from '../../application/queries/fleet-read.port';
import { FleetUnavailableError } from '../../application/ports/fleet/fleet-errors';

@Module({
  providers: [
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
      useFactory: (grpcClient: FleetGrpcClient | null) =>
        grpcClient
          ? new FleetInvitationGrpcAdapter(grpcClient)
          : new DisabledFleetInvitationPort(),
      inject: [FleetGrpcClient],
    },
    {
      provide: FLEET_INSTALLATION_PORT,
      useFactory: (grpcClient: FleetGrpcClient | null) =>
        grpcClient
          ? new FleetInstallationGrpcAdapter(grpcClient)
          : new DisabledFleetInstallationPort(),
      inject: [FleetGrpcClient],
    },
    {
      provide: FLEET_INSTALLATION_LIST_PORT,
      useFactory: (grpcClient: FleetGrpcClient | null) =>
        grpcClient
          ? new FleetInstallationGrpcAdapter(grpcClient)
          : { list: () => Promise.reject(new FleetUnavailableError(false)) },
      inject: [FleetGrpcClient],
    },
    {
      provide: FLEET_NODE_ENROLLMENT_GATE_PORT,
      useFactory: (grpcClient: FleetGrpcClient | null) =>
        grpcClient
          ? new FleetNodeEnrollmentGateGrpcAdapter(grpcClient)
          : new DisabledFleetNodeEnrollmentGatePort(),
      inject: [FleetGrpcClient],
    },
    {
      provide: FLEET_CONFIGURATION_PORT,
      useFactory: (grpcClient: FleetGrpcClient | null) =>
        grpcClient
          ? new FleetConfigurationGrpcAdapter(grpcClient)
          : disabledFleetProxy<FleetConfigurationPort>([
              'createRevision',
              'getRevision',
              'listRevisions',
              'validateConfig',
              'listCatalogComponents',
              'listTemplates',
              'instantiateTemplate',
              'composeRevision',
            ]),
      inject: [FleetGrpcClient],
    },
    {
      provide: FLEET_ROLLOUT_PORT,
      useFactory: (grpcClient: FleetGrpcClient | null) =>
        grpcClient
          ? new FleetRolloutGrpcAdapter(grpcClient)
          : disabledFleetProxy<FleetRolloutPort>([
              'getAssignment',
              'assignAgent',
              'rollbackAgent',
              'releaseManualOwnership',
              'createDeployment',
              'listDeployments',
              'getDeployment',
              'rollbackDeploymentTarget',
              'createPolicy',
              'listPolicies',
              'getPolicy',
              'updatePolicy',
              'deletePolicy',
            ]),
      inject: [FleetGrpcClient],
    },
    {
      provide: FLEET_OPERATIONS_PORT,
      useFactory: (grpcClient: FleetGrpcClient | null) =>
        grpcClient
          ? new FleetOperationsGrpcAdapter(grpcClient)
          : disabledFleetProxy<FleetOperationsPort>([
              'captureSnapshot',
              'previewProcessor',
              'getAgentDiagnostics',
              'restartCollector',
              'getRestartOperation',
            ]),
      inject: [FleetGrpcClient],
    },
    {
      provide: FLEET_RUNTIME_PORT,
      useFactory: (grpcClient: FleetGrpcClient | null) =>
        grpcClient
          ? new FleetRuntimeGrpcAdapter(grpcClient)
          : disabledFleetProxy<FleetRuntimePort>([
              'getAgentRuntime',
              'checkCompatibility',
            ]),
      inject: [FleetGrpcClient],
    },
    {
      provide: FLEET_INVENTORY_SUMMARY_PORT,
      useFactory: (grpcClient: FleetGrpcClient | null) =>
        grpcClient
          ? new FleetInventorySummaryGrpcAdapter(grpcClient)
          : disabledFleetProxy<FleetInventorySummaryPort>(['getSummary']),
      inject: [FleetGrpcClient],
    },
  ],
  exports: [
    FLEET_INSTALLATION_LIST_PORT,
    FLEET_INVITATION_PORT,
    FLEET_INSTALLATION_PORT,
    FLEET_NODE_ENROLLMENT_GATE_PORT,
    FLEET_CONFIGURATION_PORT,
    FLEET_ROLLOUT_PORT,
    FLEET_OPERATIONS_PORT,
    FLEET_RUNTIME_PORT,
    FLEET_INVENTORY_SUMMARY_PORT,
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
