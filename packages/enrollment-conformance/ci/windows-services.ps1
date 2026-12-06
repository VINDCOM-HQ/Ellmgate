$ErrorActionPreference = 'Stop'

function Invoke-Native([string]$What, [scriptblock]$Command) {
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}

function Wait-Port([int]$Port, [string]$What) {
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
      $client.Connect('127.0.0.1', $Port)
      return
    } catch {
      Start-Sleep -Seconds 2
    } finally {
      $client.Dispose()
    }
  }
  throw "$What did not listen on port $Port"
}

$pgRoot = 'C:\Program Files\PostgreSQL\17'
Invoke-Native 'installing PostgreSQL 17' { choco install postgresql17 --version 17.11.5 --no-progress -y --params '/Password:postgres /Port:5433' }
Wait-Port 5433 'PostgreSQL 17'

if ($env:PGVECTOR_COMMIT -notmatch '^[0-9a-f]{40}$') { throw 'PGVECTOR_COMMIT must be a full commit SHA' }
$source = Join-Path $env:RUNNER_TEMP 'pgvector'
New-Item -ItemType Directory -Force -Path $source | Out-Null
Invoke-Native 'initialising the pgvector checkout' { git -C $source init --quiet }
Invoke-Native 'fetching pgvector' { git -C $source fetch --quiet --depth 1 https://github.com/pgvector/pgvector.git $env:PGVECTOR_COMMIT }
Invoke-Native 'checking out pgvector' { git -C $source checkout --quiet --detach FETCH_HEAD }
$fetched = (git -C $source rev-parse HEAD).Trim()
if ($fetched -ne $env:PGVECTOR_COMMIT) { throw "pgvector checkout is $fetched, expected $env:PGVECTOR_COMMIT" }
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
Invoke-Native 'building pgvector' { cmd /c "call `"$vcvars`" && set `"PGROOT=$pgRoot`" && cd /d `"$source`" && nmake /F Makefile.win && nmake /F Makefile.win install" }

Invoke-Native 'installing Memurai (Redis-compatible)' { choco install memurai-developer --version 4.1.8 --no-progress -y }
Wait-Port 6379 'Memurai'

$env:PGPASSWORD = 'postgres'
$psql = Join-Path $pgRoot 'bin\psql.exe'
Invoke-Native 'creating the conformance roles and databases' {
  & $psql -h 127.0.0.1 -p 5433 -U postgres -d postgres -v ON_ERROR_STOP=1 `
    -c "CREATE ROLE console LOGIN PASSWORD 'console' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" `
    -c "CREATE DATABASE admin_console_conformance_test OWNER console" `
    -c "CREATE ROLE gateway LOGIN PASSWORD 'gateway' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" `
    -c "CREATE DATABASE ellmgate_gateway_conformance_test OWNER gateway"
}
Invoke-Native 'creating the pgvector extension' {
  & $psql -h 127.0.0.1 -p 5433 -U postgres -d admin_console_conformance_test -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS vector"
}
