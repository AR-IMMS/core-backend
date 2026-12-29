import { readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import {
  Controller,
  Get,
  NotFoundException,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { PublicRoute, RawResponse } from '@platform/http/api';
import {
  assertPublicCertificatePem,
  renderLinuxInstallScript,
  renderWindowsInstallScript,
  resolveRequestOrigin,
  type BootstrapHttpRequest,
  type BootstrapScriptParams,
} from './bootstrap-scripts';

/**
 * Serves public Root CA trust anchors and one-liner bootstrap scripts so fresh
 * rack nodes can install and enroll without manual SSH/SCP certificate copying.
 */
@ApiTags('Fleet Bootstrap')
@PublicRoute()
@RawResponse()
@Controller('fleet/bootstrap')
export class FleetBootstrapController {
  constructor(private readonly config: ConfigService) {}

  @Get('ca/fleet.crt')
  @ApiOperation({
    summary: 'Download public Fleet Root CA certificate (PEM)',
  })
  @ApiOkResponse({ description: 'Public X.509 Fleet Root CA certificate.' })
  @ApiNotFoundResponse({ description: 'Fleet Root CA is not configured.' })
  getFleetCaCertificate(@Res({ passthrough: true }) response: ServerResponse) {
    const pem = this.loadPublicCa(
      'FLEET_CA_CERTIFICATE',
      'FLEET_CA_CERTIFICATE_FILE',
      'Fleet Root CA',
    );
    response.setHeader('Content-Type', 'application/x-pem-file; charset=utf-8');
    response.setHeader('Cache-Control', 'public, max-age=3600');
    return pem;
  }

  @Get('ca/ingress.crt')
  @ApiOperation({
    summary: 'Download public OTLP Ingress Root CA certificate (PEM)',
  })
  @ApiOkResponse({
    description: 'Public X.509 OTLP Ingress Root CA certificate.',
  })
  @ApiNotFoundResponse({
    description: 'OTLP Ingress Root CA is not configured.',
  })
  getIngressCaCertificate(
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const pem = this.loadPublicCa(
      undefined,
      'INGRESS_CA_CERTIFICATE_FILE',
      'OTLP Ingress Root CA',
    );
    response.setHeader('Content-Type', 'application/x-pem-file; charset=utf-8');
    response.setHeader('Cache-Control', 'public, max-age=3600');
    return pem;
  }

  @Get('install.ps1')
  @ApiOperation({
    summary: 'Render Windows PowerShell one-liner bootstrap installer',
  })
  @ApiOkResponse({
    description: 'PowerShell installation & enrollment script.',
  })
  @ApiServiceUnavailableResponse({
    description: 'Fleet bootstrap endpoints are not configured.',
  })
  getWindowsInstaller(
    @Req() request: BootstrapHttpRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const params = this.resolveScriptParams(request);
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    return renderWindowsInstallScript(params);
  }

  @Get('install.sh')
  @ApiOperation({
    summary: 'Render Linux Bash one-liner bootstrap installer',
  })
  @ApiOkResponse({ description: 'Bash installation & enrollment script.' })
  @ApiServiceUnavailableResponse({
    description: 'Fleet bootstrap endpoints are not configured.',
  })
  getLinuxInstaller(
    @Req() request: BootstrapHttpRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const params = this.resolveScriptParams(request);
    response.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    return renderLinuxInstallScript(params);
  }

  private loadPublicCa(
    inlineKey: string | undefined,
    fileKey: string,
    label: string,
  ): string {
    const filePath = this.config.get<string>(fileKey);
    const inlineValue = inlineKey
      ? this.config.get<string>(inlineKey)
      : undefined;

    let raw: string | undefined;
    if (filePath) {
      try {
        raw = readFileSync(filePath, 'utf8');
      } catch {
        throw new NotFoundException(`${label} file is unavailable`);
      }
    } else if (inlineValue) {
      raw = inlineValue;
    }

    if (!raw) {
      throw new NotFoundException(`${label} is not configured`);
    }

    try {
      return assertPublicCertificatePem(raw);
    } catch {
      throw new ServiceUnavailableException(
        `${label} is invalid or unsafe to serve`,
      );
    }
  }

  private resolveScriptParams(
    request: BootstrapHttpRequest,
  ): BootstrapScriptParams {
    const fleetOrigin = this.config.get<string>(
      'FLEET_BOOTSTRAP_PUBLIC_ORIGIN',
    );
    const opampEndpoint = this.config.get<string>(
      'FLEET_BOOTSTRAP_OPAMP_ENDPOINT',
    );
    const otlpEndpoint = this.config.get<string>(
      'FLEET_BOOTSTRAP_OTLP_ENDPOINT',
    );
    if (!fleetOrigin || !opampEndpoint || !otlpEndpoint) {
      throw new ServiceUnavailableException(
        'Fleet bootstrap installer endpoints are not configured',
      );
    }

    const coreOrigin =
      this.config.get<string>('FLEET_BOOTSTRAP_CORE_ORIGIN') ??
      resolveRequestOrigin(request);
    if (!coreOrigin) {
      throw new ServiceUnavailableException(
        'Unable to determine Core API origin for Fleet bootstrap',
      );
    }

    return {
      coreOrigin,
      fleetOrigin,
      opampEndpoint,
      otlpEndpoint,
      agentVersion:
        this.config.get<string>('FLEET_BOOTSTRAP_AGENT_VERSION') ?? 'v0.2.3',
      agentRepo:
        this.config.get<string>('FLEET_BOOTSTRAP_AGENT_REPO') ??
        'AR-IMMS/telemetry-agent',
      artifactBaseUrl: this.config.get<string>(
        'FLEET_BOOTSTRAP_ARTIFACT_BASE_URL',
      ),
      defaultEnv:
        this.config.get<string>('FLEET_BOOTSTRAP_DEFAULT_ENV') ?? 'prod',
    };
  }
}
