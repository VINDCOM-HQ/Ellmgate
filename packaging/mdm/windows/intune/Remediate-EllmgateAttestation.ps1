[CmdletBinding()]
param(
    [string]$Cli = '',
    [bool]$RequireTpm = $false,
    [ValidateSet('Intune', 'ConfigMgr')]
    [string]$Platform = 'Intune'
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

$Messages = @{
    3  = 'machine policy is missing or lacks ExpectedDeploymentId or PinnedKeys; deploy the Ellmgate machine policy first.'
    5  = 'the admin console refused the request or already holds another machine attestation key for this enrolment; check the device on the Downloads page, then run ellmgate-engine.exe enrollment attest --machine --replace by hand if the key was lost.'
    6  = 'the admin console could not be reached; the next remediation run tries again.'
    7  = 'the admin console does not match the deployment or pinned keys in machine policy.'
    8  = 'the machine directory, record or attestation key failed the machine-trust checks.'
    9  = 'a machine document or attestation key could not be removed.'
    10 = 'machine attestation is not supported on this platform.'
    11 = 'no usable TPM, and a TPM-backed key is required; turn off RequireTpm or fix the TPM.'
    12 = 'the machine is not enrolled or its enrolment predates device keys; revoke it in the admin console and enrol the machine again.'
    13 = 'the admin console accepted a key that could not be recorded on this machine, and the retry with --replace failed too.'
    14 = 'the admin console''s answer was lost; the key is kept and the next remediation run finishes the registration.'
    77 = 'the script must run as SYSTEM or an elevated administrator.'
}

function Get-DefaultCli {
    $programFiles = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
    if (-not $programFiles) { return '' }
    return Join-Path $programFiles 'Ellmgate\ellmgate-engine.exe'
}

function Invoke-Attest {
    param([string]$Path, [bool]$Replace)
    $arguments = @('enrollment', 'attest', '--machine')
    if ($Replace) { $arguments += '--replace' }
    if ($RequireTpm) { $arguments += '--require-tpm' }
    $arguments += '--json'
    $ErrorActionPreference = 'Continue'
    $output = & $Path @arguments 2>$null
    return [pscustomobject]@{ ExitCode = $LASTEXITCODE; Output = ($output | Out-String) }
}

function Get-Attestation {
    param([string]$Output)
    try {
        $status = $Output | ConvertFrom-Json
    }
    catch {
        return ''
    }
    if ($status -isnot [System.Management.Automation.PSCustomObject]) { return '' }
    $property = $status.PSObject.Properties['attestation']
    if ($null -eq $property) { return '' }
    return [string]$property.Value
}

function Complete-Remediation {
    param([int]$ExitCode, [string]$Message)
    $line = "Ellmgate attestation: $Message"
    if ($Platform -eq 'ConfigMgr') {
        if ($ExitCode -ne 0) { throw $line }
        Write-Output $line
        exit 0
    }
    Write-Output $line
    exit $ExitCode
}

$enginePath = if ($Cli) { $Cli } else { Get-DefaultCli }
if (-not $enginePath -or -not (Test-Path -LiteralPath $enginePath -PathType Leaf)) {
    Complete-Remediation -ExitCode 1 -Message 'the Ellmgate engine is not installed.'
}

$result = Invoke-Attest -Path $enginePath -Replace $false
if ($result.ExitCode -eq 13) {
    $result = Invoke-Attest -Path $enginePath -Replace $true
}

if ($result.ExitCode -eq 0) {
    $attestation = Get-Attestation -Output $result.Output
    $suffix = if ($attestation) { " ($attestation)" } else { '' }
    Complete-Remediation -ExitCode 0 -Message "the machine attestation key is registered$suffix."
}

$message = $Messages[[int]$result.ExitCode]
if (-not $message) {
    $message = "enrollment attest --machine failed with exit code $($result.ExitCode)."
}
Complete-Remediation -ExitCode $result.ExitCode -Message $message
