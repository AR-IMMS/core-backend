#Requires -Version 7.4
# Compatibility entrypoint: key provisioning is now owned by canonical Infra.
$ErrorActionPreference = 'Stop'
& "$PSScriptRoot/scripts/setup-infra.ps1" --configure-local
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
