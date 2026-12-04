$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
$cluster = Join-Path $workspace 'data\postgres-dev'
$envFile = Join-Path $workspace '.env.wo044'
$postgres = 'C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe'
if (-not (Test-Path -LiteralPath $postgres) -or -not (Test-Path -LiteralPath $cluster) -or -not (Test-Path -LiteralPath $envFile)) {
  throw 'Local PostgreSQL cluster or .env.wo044 is missing.'
}
$listeners = netstat -ano -p TCP | Select-String 'LISTENING'
if ($listeners -match ':(3000|4178)\s') { throw 'Port 3000 or 4178 is already listening. Verify and stop the existing service before starting another instance.' }
& $postgres -D $cluster status *> $null
if ($LASTEXITCODE -ne 0) {
  & $postgres -D $cluster -l (Join-Path $workspace 'data\postgres-wo044.log') start
  if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL did not start; check the local log and port 55433.' }
}
# The Node --env-file values must not be shadowed by a caller's inherited settings.
foreach ($name in @('DATABASE_URL', 'PUBLIC_BASE_URL', 'NODE_ENV', 'INVITATION_TOKEN_SECRET',
  'INVITATION_MANAGER_USERNAME', 'INVITATION_MANAGER_PASSWORD_HASH', 'INVITATION_MANAGER_SESSION_SECRET',
  'INVITATION_MANAGER_ALLOWED_LAN_ORIGIN')) {
  [Environment]::SetEnvironmentVariable($name, $null, 'Process')
}
$env:PORT = '3000'
Start-Process -FilePath 'node.exe' -ArgumentList @('--env-file=.env.wo044', 'server.js') -WorkingDirectory $workspace -WindowStyle Hidden | Out-Null
$env:PORT = '4178'
Start-Process -FilePath 'node.exe' -ArgumentList @('--env-file=.env.wo044', 'scripts/invitation-manager-public-server.js') -WorkingDirectory $workspace -WindowStyle Hidden | Out-Null
Start-Sleep -Seconds 2
foreach ($address in @('http://127.0.0.1:3000/healthz', 'http://127.0.0.1:4178/healthz')) {
  if ((Invoke-WebRequest -Uri $address -UseBasicParsing -TimeoutSec 5).StatusCode -ne 200) { throw "Service health check failed: $address" }
}
Write-Output 'Local public and admin health checks succeeded.'
