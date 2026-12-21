param(
    [Parameter(Mandatory)]
    [string]$TargetDirectory,

    [string]$RuntimeCache
)

$ErrorActionPreference = 'Stop'

if (-not [System.IO.Path]::IsPathFullyQualified($TargetDirectory)) {
    throw 'Supply an absolute directory for the Chromium build and runtime.'
}

$target = [System.IO.Path]::GetFullPath($TargetDirectory)
$cache = if ($RuntimeCache) { [System.IO.Path]::GetFullPath($RuntimeCache) } else { Join-Path $target 'cef-cache' }
$runDirectory = Join-Path $target ('probe-runs/' + [guid]::NewGuid().ToString('N'))
$browserDirectory = Join-Path $runDirectory 'browser'
New-Item -ItemType Directory -Path $browserDirectory -Force | Out-Null

$environment = @{
    CARGO_TARGET_DIR = $target
    CARGO_INCREMENTAL = '0'
    CEF_PATH = $cache
    ELLMGATE_CHROMIUM_PROBE_DIR = $runDirectory
    ELLMGATE_CHROMIUM_PROFILE_DIR = $browserDirectory
    TEMP = $browserDirectory
    TMP = $browserDirectory
}
$previous = @{}

try {
    foreach ($name in $environment.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $environment[$name], 'Process')
    }

    & cargo build --locked --lib --manifest-path (Join-Path $PSScriptRoot 'Cargo.toml')
    if ($LASTEXITCODE -ne 0) {
        throw "Chromium probe build failed with exit code $LASTEXITCODE."
    }

    $binaryDirectory = Join-Path $target 'debug'
    $launcher = Join-Path $binaryDirectory 'ellmgate_chromium.exe'
    Copy-Item -LiteralPath (Join-Path $binaryDirectory 'bootstrapc.exe') -Destination $launcher

    & $launcher
    if ($LASTEXITCODE -ne 0) {
        throw "Chromium probe failed with exit code $LASTEXITCODE."
    }

    Get-Item -LiteralPath (Join-Path $runDirectory 'chromium-viewport.png')
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }

    $browser = Get-Item -LiteralPath $browserDirectory
    if (($browser.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 -or
        $browser.FullName -ne [System.IO.Path]::GetFullPath($browserDirectory) -or
        $browser.Parent.FullName -ne [System.IO.Path]::GetFullPath($runDirectory)) {
        throw 'Chromium changed the temporary browser directory. Cleanup was stopped.'
    }
    Remove-Item -LiteralPath $browser.FullName -Recurse -Force
}
