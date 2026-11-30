param(
    [string]$BindAddress = '127.0.0.1',
    [ValidateRange(1, 65535)][int]$Port = 19888,
    [switch]$Remove,
    [switch]$StartNow
)
$ErrorActionPreference = 'Stop'
$taskName = 'Reading Assistant Code Service'
$oldDescription = 'Start Docker Desktop and Reading Assistant Python/Julia services at user logon; verify and warm installed dependencies.'
$previousDescription = 'Start Docker Desktop and Reading Assistant Python/Julia/Rust services at user logon; verify and warm installed dependencies.'
$description = 'Wait for Docker Desktop login startup and restored containers; verify and warm Reading Assistant dependencies without starting Docker or containers.'
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and $existing.Description -notin @($description, $oldDescription, $previousDescription)) {
    throw "A different task named '$taskName' already exists. It was not changed."
}
if ($Remove) {
    if ($existing) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }
    Write-Host 'Login warmup removed. Docker Desktop login startup and container restart policies are unchanged.'
    exit 0
}
if ($BindAddress -notmatch '^[a-zA-Z0-9.:\[\]-]+$') { throw 'Invalid bind address.' }
$scriptPath = Join-Path $PSScriptRoot 'start-code-service.ps1'
$logPath = Join-Path $PSScriptRoot 'runtime/code-service/startup.log'
if (-not (Test-Path -LiteralPath $scriptPath)) { throw 'Keep this installer beside start-code-service.ps1.' }
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$powershell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
$arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -BindAddress "{1}" -Port {2} -WarmupOnly -LogFile "{3}"' -f $scriptPath, $BindAddress, $Port, $logPath
$action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$trigger.Delay = 'PT20S'
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 15) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Description $description -Action $action `
    -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Host "Installed: $taskName (20 seconds after $user signs in)."
Write-Host "Log: $logPath"
Write-Host 'Enable Docker Desktop > Settings > General > Start Docker Desktop when you sign in. Create the containers once before relying on restart policies.'
if ($StartNow) { Start-ScheduledTask -TaskName $taskName; Write-Host 'Started the background task now.' }
