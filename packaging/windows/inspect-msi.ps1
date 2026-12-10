param(
  [Parameter(Mandatory = $true)][string]$Msi
)

$ErrorActionPreference = 'Stop'

function Invoke-Com($Target, [string]$Name, [string]$Kind, [object[]]$Arguments) {
  $flags = [System.Reflection.BindingFlags]::$Kind
  return $Target.GetType().InvokeMember($Name, $flags, $null, $Target, $Arguments)
}

function Get-Rows($Database, [string]$Sql, [int]$Columns) {
  $view = Invoke-Com $Database 'OpenView' 'InvokeMethod' @($Sql)
  Invoke-Com $view 'Execute' 'InvokeMethod' @() | Out-Null
  $rows = New-Object System.Collections.Generic.List[object]
  while ($null -ne ($record = Invoke-Com $view 'Fetch' 'InvokeMethod' @())) {
    $fields = New-Object System.Collections.Generic.List[string]
    foreach ($index in 1..$Columns) {
      $fields.Add((Invoke-Com $record 'StringData' 'GetProperty' @($index)))
    }
    $rows.Add($fields.ToArray())
  }
  Invoke-Com $view 'Close' 'InvokeMethod' @() | Out-Null
  return , $rows.ToArray()
}

$installer = New-Object -ComObject WindowsInstaller.Installer
$path = (Resolve-Path -LiteralPath $Msi).Path
$database = Invoke-Com $installer 'OpenDatabase' 'InvokeMethod' @($path, 0)

$properties = @{}
foreach ($row in (Get-Rows $database 'SELECT `Property`, `Value` FROM `Property`' 2)) {
  $properties[$row[0]] = $row[1]
}

$summary = Invoke-Com $database 'SummaryInformation' 'GetProperty' @(0)
$wordCount = Invoke-Com $summary 'Property' 'GetProperty' @(15)

$sequence = foreach ($row in (Get-Rows $database 'SELECT `Action`, `Condition`, `Sequence` FROM `InstallExecuteSequence`' 3)) {
  [ordered]@{ action = $row[0]; condition = $row[1]; sequence = [int]$row[2] }
}
$customActions = foreach ($row in (Get-Rows $database 'SELECT `Action`, `Type`, `Source`, `Target` FROM `CustomAction`' 4)) {
  [ordered]@{ action = $row[0]; type = [int]$row[1]; source = $row[2]; target = $row[3] }
}
$upgrades = foreach ($row in (Get-Rows $database 'SELECT `UpgradeCode`, `VersionMin`, `VersionMax`, `Attributes`, `ActionProperty` FROM `Upgrade`' 5)) {
  [ordered]@{ upgradeCode = $row[0]; versionMin = $row[1]; versionMax = $row[2]; attributes = [int]$row[3]; actionProperty = $row[4] }
}
$registry = foreach ($row in (Get-Rows $database 'SELECT `Root`, `Key`, `Name`, `Value` FROM `Registry`' 4)) {
  [ordered]@{ root = [int]$row[0]; key = $row[1]; name = $row[2]; value = $row[3] }
}
$lockTables = Get-Rows $database 'SELECT `Name` FROM `_Tables` WHERE `Name` = ''MsiLockPermissionsEx''' 1
$lockPermissions = if ($lockTables.Count -gt 0) {
  foreach ($row in (Get-Rows $database 'SELECT `LockObject`, `Table`, `SDDLText`, `Condition` FROM `MsiLockPermissionsEx`' 4)) {
    [ordered]@{ lockObject = $row[0]; table = $row[1]; sddl = $row[2]; condition = $row[3] }
  }
}
$files = foreach ($row in (Get-Rows $database 'SELECT `FileName` FROM `File`' 1)) {
  ($row[0] -split '\|')[-1]
}
$serviceTables = Get-Rows $database 'SELECT `Name` FROM `_Tables` WHERE `Name` = ''ServiceInstall''' 1
$services = if ($serviceTables.Count -gt 0) {
  foreach ($row in (Get-Rows $database 'SELECT `Name`, `ServiceType`, `StartType`, `StartName` FROM `ServiceInstall`' 4)) {
    [ordered]@{ name = $row[0]; serviceType = [int]$row[1]; startType = [int]$row[2]; startName = $row[3] }
  }
}
$controlTables = Get-Rows $database 'SELECT `Name` FROM `_Tables` WHERE `Name` = ''ServiceControl''' 1
$serviceControls = if ($controlTables.Count -gt 0) {
  foreach ($row in (Get-Rows $database 'SELECT `Name`, `Event` FROM `ServiceControl`' 2)) {
    [ordered]@{ name = $row[0]; event = [int]$row[1] }
  }
}
$configTables = Get-Rows $database 'SELECT `Name` FROM `_Tables` WHERE `Name` = ''MsiServiceConfig''' 1
$serviceConfigs = if ($configTables.Count -gt 0) {
  foreach ($row in (Get-Rows $database 'SELECT `Name`, `Event`, `ConfigType`, `Argument` FROM `MsiServiceConfig`' 4)) {
    [ordered]@{ name = $row[0]; event = [int]$row[1]; configType = [int]$row[2]; argument = $row[3] }
  }
}

$result = [ordered]@{
  properties    = $properties
  wordCount     = $wordCount
  sequence      = @($sequence)
  customActions = @($customActions)
  upgrades      = @($upgrades)
  registry      = @($registry)
  lockPermissions = @($lockPermissions)
  files         = @($files)
  services      = @($services)
  serviceControls = @($serviceControls)
  serviceConfigs = @($serviceConfigs)
}

$result | ConvertTo-Json -Depth 6
