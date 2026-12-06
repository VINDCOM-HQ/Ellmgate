[CmdletBinding()]
param(
    [string]$Cli = '',
    [ValidateSet('Intune', 'ConfigMgr')]
    [string]$Platform = 'Intune'
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

function Get-DefaultCli {
    $programFiles = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
    if (-not $programFiles) { return '' }
    return Join-Path $programFiles 'Ellmgate\ellmgate-engine.exe'
}

function Get-Field {
    param($Object, [string]$Name)
    if ($null -eq $Object -or $Object -isnot [System.Management.Automation.PSCustomObject]) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property) { return $null }
    return $property.Value
}

function Invoke-Engine {
    param([string]$Path, [string[]]$Arguments)
    $ErrorActionPreference = 'Continue'
    $output = & $Path @Arguments 2>$null
    return [pscustomobject]@{ ExitCode = $LASTEXITCODE; Output = ($output | Out-String) }
}

function Complete-Detection {
    param([bool]$Compliant, [string]$Detail)
    if ($Platform -eq 'ConfigMgr') {
        if ($Compliant) { Write-Output 'Compliant' } else { Write-Output "NonCompliant: $Detail" }
        exit 0
    }
    if ($Compliant) {
        Write-Output "Ellmgate attestation: compliant ($Detail)"
        exit 0
    }
    Write-Output "Ellmgate attestation: not compliant ($Detail)"
    exit 1
}

function Get-MachineStatus {
    param([string]$Path)
    $result = Invoke-Engine -Path $Path -Arguments @('enrollment', 'status', '--machine', '--json')
    if ($result.ExitCode -ne 0) { return $null }
    try {
        return $result.Output | ConvertFrom-Json
    }
    catch {
        return $null
    }
}

$enginePath = if ($Cli) { $Cli } else { Get-DefaultCli }
if (-not $enginePath -or -not (Test-Path -LiteralPath $enginePath -PathType Leaf)) {
    Complete-Detection -Compliant $false -Detail 'the Ellmgate engine is not installed'
}

$status = Get-MachineStatus -Path $enginePath
$machine = Get-Field -Object $status -Name 'machine'
if ($null -eq $machine) {
    Complete-Detection -Compliant $false -Detail 'the engine did not report a machine status; update the Ellmgate engine'
}

$state = Get-Field -Object $status -Name 'state'
$deviceKey = Get-Field -Object $machine -Name 'deviceKey'
$attestation = Get-Field -Object $machine -Name 'attestation'
$attestationState = Get-Field -Object $attestation -Name 'state'
$protection = Get-Field -Object $attestation -Name 'protection'

if ($attestationState -eq 'registered' -and $deviceKey -eq 'present') {
    Complete-Detection -Compliant $true -Detail "registered, $protection"
}

Complete-Detection -Compliant $false -Detail "state=$state deviceKey=$deviceKey attestation=$attestationState"
