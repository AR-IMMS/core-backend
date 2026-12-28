export interface BootstrapScriptParams {
  readonly coreOrigin: string;
  readonly fleetOrigin: string;
  readonly opampEndpoint: string;
  readonly otlpEndpoint: string;
  readonly agentVersion: string;
  readonly agentRepo: string;
  readonly artifactBaseUrl?: string;
  readonly defaultEnv: string;
}

export interface BootstrapHttpRequest {
  protocol?: string;
  headers?: Record<string, string | string[] | undefined>;
}

export interface InvitationCommands {
  readonly install: {
    readonly linux: string;
    readonly windows: string;
  };
  readonly re_enroll: {
    readonly linux: string;
    readonly windows: string;
    readonly interactive: string;
  };
}

/**
 * Resolves the public Core API origin from forwarded headers or request metadata.
 */
export function resolveRequestOrigin(
  request: BootstrapHttpRequest,
): string | undefined {
  const host = firstHeaderValue(request.headers?.host);
  if (!host) {
    return undefined;
  }
  const forwardedProto = firstHeaderValue(
    request.headers?.['x-forwarded-proto'],
  );
  const proto = forwardedProto || request.protocol || 'https';
  return `${proto}://${host}`;
}

function firstHeaderValue(
  value: string | string[] | undefined,
): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  if (!first) {
    return undefined;
  }
  const segment = first.split(',')[0]?.trim();
  return segment || undefined;
}

/**
 * Renders ready-to-run install and re-enroll commands using `<INVITATION_TOKEN>`
 * placeholder (never embeds raw secret tokens in URLs or command strings).
 */
export function renderInvitationCommands(params: {
  readonly coreOrigin: string;
  readonly fleetOrigin: string;
}): InvitationCommands {
  const coreOrigin = trimTrailingSlash(params.coreOrigin);
  const fleetOrigin = trimTrailingSlash(params.fleetOrigin);
  return {
    install: {
      linux: [
        'export AR_IMMS_FLEET_INVITATION_TOKEN="<INVITATION_TOKEN>"',
        `curl -fsSL "${coreOrigin}/api/v1/fleet/bootstrap/install.sh" | sudo -E bash`,
      ].join('\n'),
      windows: [
        '$env:AR_IMMS_FLEET_INVITATION_TOKEN = "<INVITATION_TOKEN>"',
        `irm "${coreOrigin}/api/v1/fleet/bootstrap/install.ps1" | iex`,
      ].join('\n'),
    },
    re_enroll: {
      linux: [
        'export AR_IMMS_FLEET_INVITATION_TOKEN="<INVITATION_TOKEN>"',
        `sudo -E agentctl enroll --re-enroll --fleet-origin "${fleetOrigin}" --provision-supervisor`,
      ].join('\n'),
      windows: [
        '$env:AR_IMMS_FLEET_INVITATION_TOKEN = "<INVITATION_TOKEN>"',
        `agentctl.exe enroll --re-enroll --fleet-origin "${fleetOrigin}" --provision-supervisor`,
      ].join('\n'),
      interactive: 'agentctl enroll',
    },
  };
}

/**
 * Validates that a loaded PEM file contains only public X.509 certificate(s)
 * and never exposes private key material.
 */
export function assertPublicCertificatePem(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (/PRIVATE KEY/i.test(normalized)) {
    throw new Error('Certificate source must not contain private key material');
  }
  if (
    !normalized.includes('-----BEGIN CERTIFICATE-----') ||
    !normalized.includes('-----END CERTIFICATE-----')
  ) {
    throw new Error(
      'Certificate source does not contain a valid PEM certificate',
    );
  }
  return `${normalized}\n`;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function resolveDefaultReleaseBase(params: BootstrapScriptParams): string {
  const custom = params.artifactBaseUrl?.trim();
  if (custom) {
    return trimTrailingSlash(custom);
  }
  return `https://github.com/${params.agentRepo}/releases/download/${params.agentVersion}`;
}

/**
 * Renders the Windows PowerShell one-liner installer script that downloads
 * agentctl, verifies its SHA-256 checksum, fetches the public Fleet and Ingress
 * Root CAs over HTTPS, installs the agent service, and enrolls the node.
 */
export function renderWindowsInstallScript(
  params: BootstrapScriptParams,
): string {
  const coreOrigin = trimTrailingSlash(params.coreOrigin);
  const fleetOrigin = trimTrailingSlash(params.fleetOrigin);
  const opampEndpoint = trimTrailingSlash(params.opampEndpoint);
  const otlpEndpoint = trimTrailingSlash(params.otlpEndpoint);
  const defaultReleaseBase = resolveDefaultReleaseBase(params);

  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '',
    '$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())',
    'if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {',
    "  throw 'Please run this installer from an Administrator PowerShell terminal.'",
    '}',
    '',
    'if ([string]::IsNullOrWhiteSpace($env:AR_IMMS_FLEET_INVITATION_TOKEN)) {',
    "  throw 'AR_IMMS_FLEET_INVITATION_TOKEN is required. Set $env:AR_IMMS_FLEET_INVITATION_TOKEN before running this script.'",
    '}',
    '',
    '$osArch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()',
    'switch ($osArch) {',
    "  'X64'   { $arch = 'amd64' }",
    "  'Arm64' { $arch = 'arm64' }",
    '  default { throw "Unsupported Windows architecture: $osArch" }',
    '}',
    '',
    "$baseDir = Join-Path $env:ProgramData 'ar-imms'",
    "$binDir = Join-Path $baseDir 'bin'",
    "$certDir = Join-Path $baseDir 'certs'",
    'New-Item -ItemType Directory -Force -Path $binDir, $certDir | Out-Null',
    '',
    `$defaultReleaseBase = ${psQuote(defaultReleaseBase)}`,
    "$releaseBase = if (-not [string]::IsNullOrWhiteSpace($env:AR_IMMS_ARTIFACT_BASE_URL)) { $env:AR_IMMS_ARTIFACT_BASE_URL.TrimEnd('/') } else { $defaultReleaseBase }",
    '$binaryName = "agentctl-windows-$arch.exe"',
    `$coreOrigin = ${psQuote(coreOrigin)}`,
    `$fleetOrigin = ${psQuote(fleetOrigin)}`,
    `$opampEndpoint = ${psQuote(opampEndpoint)}`,
    `$otlpEndpoint = ${psQuote(otlpEndpoint)}`,
    `$agentEnv = ${psQuote(params.defaultEnv)}`,
    '',
    "$agentctlPath = Join-Path $binDir 'agentctl.exe'",
    "$sumsPath = Join-Path $env:TEMP 'ar-imms-SHA256SUMS.txt'",
    "$fleetCaPath = Join-Path $certDir 'fleet-root.crt'",
    "$ingressCaPath = Join-Path $certDir 'ingress-root.crt'",
    '',
    "Write-Host 'Downloading AR-IMMS Telemetry Agent...' -ForegroundColor Cyan",
    'Invoke-WebRequest -UseBasicParsing -Uri "$releaseBase/$binaryName" -OutFile $agentctlPath',
    'Invoke-WebRequest -UseBasicParsing -Uri "$releaseBase/SHA256SUMS.txt" -OutFile $sumsPath',
    '',
    '$expectedLine = Get-Content -Path $sumsPath | Where-Object { $_ -match ("  " + [regex]::Escape($binaryName) + "$") } | Select-Object -First 1',
    'if (-not $expectedLine) {',
    '  throw "Checksum entry for $binaryName not found in SHA256SUMS.txt"',
    '}',
    "$expectedHash = ($expectedLine -split '\\s+')[0].ToLowerInvariant()",
    '$actualHash = (Get-FileHash -Path $agentctlPath -Algorithm SHA256).Hash.ToLowerInvariant()',
    'if ($actualHash -ne $expectedHash) {',
    '  Remove-Item -Force -ErrorAction SilentlyContinue $agentctlPath',
    '  throw "SHA-256 verification failed for $binaryName (expected $expectedHash, got $actualHash)"',
    '}',
    '',
    "Write-Host 'Fetching public Fleet & Ingress Root CAs...' -ForegroundColor Cyan",
    'Invoke-WebRequest -UseBasicParsing -Uri "$coreOrigin/api/v1/fleet/bootstrap/ca/fleet.crt" -OutFile $fleetCaPath',
    'Invoke-WebRequest -UseBasicParsing -Uri "$coreOrigin/api/v1/fleet/bootstrap/ca/ingress.crt" -OutFile $ingressCaPath',
    '',
    "Write-Host 'Installing AR-IMMS Telemetry Agent service...' -ForegroundColor Cyan",
    '& $agentctlPath install `',
    '  --opamp-server-url $opampEndpoint `',
    '  --opamp-credential-source fleet `',
    '  --gateway-endpoint $otlpEndpoint `',
    '  --otlp-ca-file $ingressCaPath `',
    '  --env $agentEnv',
    'if ($LASTEXITCODE -ne 0) { throw "agentctl install failed with exit code $LASTEXITCODE" }',
    '',
    "Write-Host 'Enrolling node with Fleet Management Server...' -ForegroundColor Cyan",
    '& $agentctlPath enroll `',
    '  --fleet-origin $fleetOrigin `',
    '  --fleet-ca-file $fleetCaPath `',
    '  --provision-supervisor',
    'if ($LASTEXITCODE -ne 0) { throw "agentctl enroll failed with exit code $LASTEXITCODE" }',
    '',
    '& $agentctlPath status',
    '',
  ].join('\r\n');
}

/**
 * Renders the Linux Bash one-liner installer script (LF line endings).
 */
export function renderLinuxInstallScript(
  params: BootstrapScriptParams,
): string {
  const coreOrigin = trimTrailingSlash(params.coreOrigin);
  const fleetOrigin = trimTrailingSlash(params.fleetOrigin);
  const opampEndpoint = trimTrailingSlash(params.opampEndpoint);
  const otlpEndpoint = trimTrailingSlash(params.otlpEndpoint);
  const defaultReleaseBase = resolveDefaultReleaseBase(params);

  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    'if [[ ${EUID:-$(id -u)} -ne 0 ]]; then',
    '  echo "ERROR: Run this installer as root (sudo -E bash)." >&2',
    '  exit 1',
    'fi',
    'if [[ -z ${AR_IMMS_FLEET_INVITATION_TOKEN:-} ]]; then',
    '  echo "ERROR: AR_IMMS_FLEET_INVITATION_TOKEN is required." >&2',
    '  exit 1',
    'fi',
    'for cmd in curl sha256sum install; do',
    '  command -v "$cmd" >/dev/null || { echo "ERROR: Missing required tool: $cmd" >&2; exit 1; }',
    'done',
    '',
    'UNAME_ARCH=$(uname -m)',
    'case "$UNAME_ARCH" in',
    '  x86_64|amd64) ARCH="amd64" ;;',
    '  aarch64|arm64) ARCH="arm64" ;;',
    '  *) echo "ERROR: Unsupported Linux architecture: $UNAME_ARCH" >&2; exit 1 ;;',
    'esac',
    '',
    `DEFAULT_RELEASE_BASE=${shQuote(defaultReleaseBase)}`,
    'RELEASE_BASE="${AR_IMMS_ARTIFACT_BASE_URL:-$DEFAULT_RELEASE_BASE}"',
    'RELEASE_BASE="${RELEASE_BASE%/}"',
    'BINARY_NAME="agentctl-linux-${ARCH}"',
    `CORE_ORIGIN=${shQuote(coreOrigin)}`,
    `FLEET_ORIGIN=${shQuote(fleetOrigin)}`,
    `OPAMP_ENDPOINT=${shQuote(opampEndpoint)}`,
    `OTLP_ENDPOINT=${shQuote(otlpEndpoint)}`,
    `AGENT_ENV=${shQuote(params.defaultEnv)}`,
    '',
    'CERT_DIR=/etc/ar-imms/certs',
    'AGENTCTL_BIN=/usr/local/bin/agentctl',
    'TMP_DIR=$(mktemp -d)',
    'trap \'rm -rf -- "$TMP_DIR"\' EXIT',
    '',
    'echo "Downloading AR-IMMS Telemetry Agent..."',
    'curl -fsSL "$RELEASE_BASE/$BINARY_NAME" -o "$TMP_DIR/$BINARY_NAME"',
    'curl -fsSL "$RELEASE_BASE/SHA256SUMS.txt" -o "$TMP_DIR/SHA256SUMS.txt"',
    '(cd "$TMP_DIR" && grep -E "  ${BINARY_NAME}$" SHA256SUMS.txt | sha256sum -c -)',
    'install -m 0755 "$TMP_DIR/$BINARY_NAME" "$AGENTCTL_BIN"',
    '',
    'echo "Fetching public Fleet & Ingress Root CAs..."',
    'install -d -m 0755 "$CERT_DIR"',
    'curl -fsSL "$CORE_ORIGIN/api/v1/fleet/bootstrap/ca/fleet.crt" -o "$CERT_DIR/fleet-root.crt"',
    'curl -fsSL "$CORE_ORIGIN/api/v1/fleet/bootstrap/ca/ingress.crt" -o "$CERT_DIR/ingress-root.crt"',
    'chmod 0644 "$CERT_DIR/fleet-root.crt" "$CERT_DIR/ingress-root.crt"',
    '',
    'echo "Installing AR-IMMS Telemetry Agent service..."',
    '"$AGENTCTL_BIN" install \\',
    '  --opamp-server-url "$OPAMP_ENDPOINT" \\',
    '  --opamp-credential-source fleet \\',
    '  --gateway-endpoint "$OTLP_ENDPOINT" \\',
    '  --otlp-ca-file "$CERT_DIR/ingress-root.crt" \\',
    '  --env "$AGENT_ENV"',
    '',
    'if [[ "${AR_IMMS_ENABLE_DOCKER_DISCOVERY:-0}" == "1" ]] && getent group docker >/dev/null 2>&1; then',
    '  if id -u arimms-agent >/dev/null 2>&1; then',
    '    echo "Enabling opt-in Docker discovery: adding arimms-agent to docker group."',
    '    usermod -aG docker arimms-agent',
    '  fi',
    'fi',
    '',
    'echo "Enrolling node with Fleet Management Server..."',
    '"$AGENTCTL_BIN" enroll \\',
    '  --fleet-origin "$FLEET_ORIGIN" \\',
    '  --fleet-ca-file "$CERT_DIR/fleet-root.crt" \\',
    '  --provision-supervisor',
    '',
    '"$AGENTCTL_BIN" status',
    '',
  ].join('\n');
}
