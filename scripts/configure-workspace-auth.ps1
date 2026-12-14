$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$envFile = Join-Path $root '.env'
if (!(Test-Path -LiteralPath $envFile)) { throw 'Run start-workspace-db.ps1 first.' }
$statusJson = npx.cmd --yes supabase@3.4.0 status -o json
if ($LASTEXITCODE -ne 0) { throw 'The local Supabase stack is unavailable.' }
$status = ($statusJson -join "`n") | ConvertFrom-Json
if ($status.API_URL -ne 'http://127.0.0.1:55431' -or !$status.ANON_KEY -or !$status.SERVICE_ROLE_KEY) {
  throw 'Supabase status does not match the enhancement stack.'
}
$lines = Get-Content -LiteralPath $envFile | Where-Object {
  $_ -notmatch '^(NEXT_PUBLIC_SUPABASE_URL|NEXT_PUBLIC_SUPABASE_ANON_KEY|SUPABASE_SECRET_ROLE_KEY)='
}
[IO.File]::WriteAllLines($envFile, [string[]]($lines + @(
  "NEXT_PUBLIC_SUPABASE_URL=$($status.API_URL)",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY=$($status.ANON_KEY)",
  "SUPABASE_SECRET_ROLE_KEY=$($status.SERVICE_ROLE_KEY)"
)))
Write-Host 'Saved enhancement Auth and Storage settings to the ignored .env file.'
