param(
  [string]$PgBin = 'C:\Program Files\PostgreSQL\17\bin',
  [switch]$Stop
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$state = Join-Path $root '.workspace'
$data = '.workspace/postgres-sandbox'
$envFile = Join-Path $root '.env'
$port = 55439
$dbUser = 'seed_workspace'
$dbName = 'seed_enhancement'

function Invoke-Pg([string]$program, [string[]]$arguments) {
  & (Join-Path $PgBin "$program.exe") @arguments
  if ($LASTEXITCODE -ne 0) { throw "$program failed with exit code $LASTEXITCODE" }
}

if ($Stop) {
  Invoke-Pg pg_ctl @('-D', $data, '-m', 'fast', '-w', 'stop')
  return
}

New-Item -ItemType Directory -Force -Path $state | Out-Null
$pwFile = '.workspace/postgres-password'
if (!(Test-Path -LiteralPath $pwFile)) {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  [IO.File]::WriteAllText((Join-Path $root $pwFile), [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant())
}
$password = [IO.File]::ReadAllText((Join-Path $root $pwFile))

if (!(Test-Path -LiteralPath (Join-Path $data 'PG_VERSION'))) {
  Invoke-Pg initdb @('-D', $data, "--username=$dbUser", '--auth=scram-sha-256', "--pwfile=$pwFile", '--encoding=UTF8', '--no-locale')
  Add-Content -LiteralPath (Join-Path $data 'postgresql.conf') -Value @(
    "listen_addresses = '127.0.0.1'",
    "port = $port",
    "max_connections = 30"
  )
}

& (Join-Path $PgBin 'pg_ctl.exe') -D $data status | Out-Null
if ($LASTEXITCODE -ne 0) {
  Invoke-Pg pg_ctl @('-D', $data, '-l', '.workspace/postgres.log', '-w', '-t', '20', 'start')
}

$previousPassword = $env:PGPASSWORD
$env:PGPASSWORD = $password
try {
  $connection = @('-X', '-w', '-h', '127.0.0.1', '-p', "$port", '-U', $dbUser, '-v', 'ON_ERROR_STOP=1')
  $destination = Invoke-Pg psql ($connection + @('-d', 'postgres', '-Atc', 'SHOW data_directory'))
  if ([IO.Path]::GetFullPath($destination) -ne [IO.Path]::GetFullPath((Join-Path $root $data))) {
    throw 'PostgreSQL data directory does not match the enhancement workspace.'
  }
  $exists = Invoke-Pg psql ($connection + @('-d', 'postgres', '-Atc', "SELECT 1 FROM pg_database WHERE datname = '$dbName'"))
  if ($exists -ne '1') {
    Invoke-Pg psql ($connection + @('-d', 'postgres', '-c', "CREATE DATABASE $dbName"))
  }
  Invoke-Pg psql ($connection + @('-d', 'postgres', '-c', "ALTER DATABASE $dbName SET seed.workspace = 'seed-enhancement-v1'"))
} finally {
  $env:PGPASSWORD = $previousPassword
}

if (!(Test-Path -LiteralPath $envFile)) {
  $url = "postgresql://${dbUser}:${password}@127.0.0.1:${port}/${dbName}?schema=public"
  [IO.File]::WriteAllLines($envFile, [string[]]@(
    "DATABASE_URL=$url",
    "DIRECT_URL=$url",
    'NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:55431',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY=replace-with-local-anon-key',
    'SUPABASE_SECRET_ROLE_KEY=replace-with-local-service-role-key'
  ))
}
Write-Host "Enhancement database ready on 127.0.0.1:$port/$dbName. Existing .env files are preserved."
