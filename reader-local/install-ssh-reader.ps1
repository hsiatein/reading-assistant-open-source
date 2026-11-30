#requires -Version 5.1
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-zA-Z0-9_.-]+$')][string]$SshHost,
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-zA-Z0-9_.-]+$')][string]$RemoteAddress,
    [ValidateRange(1024,65535)][int]$RemotePort=9540,
    [ValidateRange(1024,65535)][int]$LocalPort=19540,
    [switch]$StartNow
)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$configPath=Join-Path $root 'runtime\tray\services.local.json'
if(-not (Test-Path -LiteralPath $configPath)){throw 'Install the reading assistant tray first.'}
$config=Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
if(-not (Test-Path -LiteralPath $config.TrayExecutable)){throw 'Tray launcher is missing.'}
$ssh=(Get-Command ssh.exe -ErrorAction Stop).Source
$name='Reading Assistant Local Reader'
$description='Loopback-only NAS reader tunnel, hosted by the existing console-free reading assistant tray.'
$old=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if($old -and $old.Description -ne $description){throw 'An unrelated task uses this name.'}
if($old -and $old.State -eq 'Running'){throw 'Stop the existing reader tunnel before changing its configuration.'}
$backup=Join-Path $root ('runtime\tray\backup-reader-local-'+(Get-Date -Format yyyyMMdd-HHmmss))
New-Item -ItemType Directory -Path $backup | Out-Null
Copy-Item -LiteralPath $configPath -Destination (Join-Path $backup 'services.local.json')
if($old){Export-ScheduledTask -TaskName $name | Set-Content -LiteralPath (Join-Path $backup 'reader-local.xml') -Encoding Unicode}
$forward='127.0.0.1:'+ $LocalPort +':'+ $RemoteAddress +':'+ $RemotePort
$entry=[pscustomobject]@{
    Id='reader-local';Name='本机书库 / 语音入口';ControlMode='ssh-tunnel';TaskName=$name
    Execute=$ssh;Arguments=('-N -T -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -L '+$forward+' '+$SshHost)
    WorkingDirectory=$root;LogDirectory=(Join-Path $root 'runtime\tray')
    HealthUrls=@('http://localhost:'+$LocalPort+'/_assist/voice/status')
}
$config.Services=@($config.Services | Where-Object Id -ne 'reader-local')+@($entry)
[IO.File]::WriteAllText($configPath,($config | ConvertTo-Json -Depth 20),[Text.UTF8Encoding]::new($false))
$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user;$trigger.Delay='PT15S'
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$action=New-ScheduledTaskAction -Execute $config.TrayExecutable -Argument ('--job "'+$configPath+'" reader-local') -WorkingDirectory $root
Register-ScheduledTask -TaskName $name -Description $description -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
if($StartNow){Start-ScheduledTask -TaskName $name}
Write-Output ('Installed hidden local reader tunnel: http://localhost:'+$LocalPort+'/ ; backup: '+$backup)
