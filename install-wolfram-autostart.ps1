param(
    [string]$KernelPath,
    [string]$PythonPath = 'python',
    [string]$ListenAddress = '127.0.0.1',
    [ValidateRange(1,65535)][int]$Port = 19889,
    [string]$AllowPeer = '',
    [switch]$StartNow,
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$taskName = 'Reading Assistant Wolfram'
$description = 'Run the optional native Wolfram math bridge for the reading assistant.'
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and $existing.Description -ne $description) { throw 'An unrelated task uses this name; it was not changed.' }
if ($Remove) {
    if ($existing) { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }
    Write-Host 'Wolfram automatic startup removed.'; exit 0
}
if (-not $KernelPath -or -not (Test-Path -LiteralPath $KernelPath -PathType Leaf)) { throw 'Provide the installed Wolfram kernel path.' }
$resolvedKernel = (Resolve-Path -LiteralPath $KernelPath).Path
$resolvedPython = (Get-Command $PythonPath -ErrorAction Stop).Source
$null = [Net.IPAddress]::Parse($ListenAddress)
if ($AllowPeer) { $null = [Net.IPAddress]::Parse($AllowPeer) }
if (@($resolvedKernel,$resolvedPython) | Where-Object { $_.Contains('"') -or $_.Contains("`n") }) { throw 'Invalid executable path.' }
$script = Join-Path $PSScriptRoot 'start-wolfram-service.ps1'
$arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -KernelPath "{1}" -PythonPath "{2}" -ListenAddress "{3}" -Port {4}' -f $script,$resolvedKernel,$resolvedPython,$ListenAddress,$Port
if ($AllowPeer) { $arguments += ' -AllowPeer "' + $AllowPeer + '"' }
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -Argument $arguments -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user; $trigger.Delay = 'PT30S'
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Description $description -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Host 'Installed Wolfram startup: 30 seconds after sign-in.'
if ($StartNow) { Start-ScheduledTask -TaskName $taskName; Write-Host 'Started the Wolfram bridge.' }
