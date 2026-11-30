param([string]$PythonPath = '', [string]$ProfilePath = '', [string]$BindAddress = '127.0.0.1',
      [ValidateRange(1,65535)][int]$Port = 19887, [ValidateRange(1,65535)][int]$EnginePort = 19886,
      [string]$FFmpegPath = 'ffmpeg', [switch]$StartNow, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$taskName = 'Reading Assistant GPT-SoVITS'
$description = 'Run the configured GPT-SoVITS engine and reading cache bridge at user logon, without a WebUI.'
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and $existing.Description -ne $description) { throw 'An unrelated task uses this name; it was not changed.' }
if ($Remove) { if ($existing) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }; exit 0 }
if (-not (Test-Path -LiteralPath $PythonPath -PathType Leaf)) { throw 'Pass -PythonPath with the Python executable from your GPT-SoVITS environment.' }
$PythonPath = (Resolve-Path -LiteralPath $PythonPath).Path
if (-not $ProfilePath) { $ProfilePath = Join-Path $PSScriptRoot 'voice/profile.json' }
$ProfilePath = (Resolve-Path -LiteralPath $ProfilePath).Path
$parsedAddress = $null
if (-not [Net.IPAddress]::TryParse($BindAddress,[ref]$parsedAddress)) { throw 'Provide a local IP address.' }
if ($FFmpegPath.Contains('"')) { throw 'Invalid FFmpeg executable path.' }
$scriptPath = Join-Path $PSScriptRoot 'start-voice-autostart.ps1'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$powershell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
$arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -PythonPath "{1}" -ProfilePath "{2}" -BindAddress "{3}" -Port {4} -EnginePort {5} -FFmpegPath "{6}"' -f $scriptPath,$PythonPath,$ProfilePath,$BindAddress,$Port,$EnginePort,$FFmpegPath
$action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user; $trigger.Delay = 'PT30S'
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
# The public voice launcher serves requests for the lifetime of this task.
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Description $description -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Host 'Installed: Reading Assistant GPT-SoVITS (30 seconds after sign-in).'
if ($StartNow) { Start-ScheduledTask -TaskName $taskName; Write-Host 'Started the background task now.' }
