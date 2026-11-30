#requires -Version 5.1
param([switch]$StartNow,[switch]$Restore,[switch]$EnableDockerStartup)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$runtime=Join-Path $root 'runtime\tray'
$configPath=Join-Path $runtime 'services.local.json'
$taskName='Reading Assistant Tray'
$description='Show one reading-assistant tray icon; service tasks use a console-free launcher.'
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
$oldTray=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if($oldTray -and $oldTray.Description -ne $description){throw 'An unrelated task uses the tray task name.'}
if($Restore){
    $cfg=Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if($cfg.DockerStartup.Enabled){throw 'Restore Docker login startup before removing the tray startup owner; see docs/docker-tray-startup.md.'}
    foreach($entry in $cfg.Services){
        if(-not $entry.TaskName){continue}
        $action=New-ScheduledTaskAction -Execute $entry.Execute -Argument $entry.Arguments -WorkingDirectory $entry.WorkingDirectory
        Set-ScheduledTask -TaskName $entry.TaskName -Action $action | Out-Null
    }
    if($oldTray){Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue;Unregister-ScheduledTask -TaskName $taskName -Confirm:$false}
    Write-Host 'Restored original service task actions. Running service processes were not stopped.';exit 0
}
$previous=if(Test-Path -LiteralPath $configPath){Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json}else{$null}
$services=@()
$names=@(@{Id='code';Name='代码 / 硬件 / Typst';Task='Reading Assistant Code Service';Port=19888;Log='runtime\code-service'},@{Id='voice';Name='GPT-SoVITS 朗读';Task='Reading Assistant GPT-SoVITS';Port=19887;Log='voice\.runtime'},@{Id='wolfram';Name='Wolfram / MMA';Task='Reading Assistant Wolfram';Port=19889;Log='runtime\tray'})
$backup=Join-Path $runtime ('backup-'+(Get-Date -Format yyyyMMdd-HHmmss));New-Item -ItemType Directory -Path $backup | Out-Null
foreach($item in $names){
    $task=Get-ScheduledTask -TaskName $item.Task -ErrorAction SilentlyContinue
    if(-not $task){continue}
    Export-ScheduledTask -TaskName $item.Task | Set-Content -LiteralPath (Join-Path $backup ($item.Id+'.xml')) -Encoding Unicode
    $action=@($task.Actions)
    if($action.Count -ne 1){throw ('Unexpected task actions: '+$item.Task)}
    if($action[0].Execute -in @((Join-Path $runtime 'ReadingAssistantTray.exe'),$previous.TrayExecutable)){
        $saved=@($previous.Services | Where-Object {$_.Id -eq $item.Id});if($saved.Count -ne 1){throw 'Original task configuration is missing.'}
        $services+=$saved[0];continue
    }
    if($action[0].Execute -notmatch '(?i)powershell\.exe$' -or -not $action[0].Arguments.Contains($root)){throw ('Task is not a recognized local reader script: '+$item.Task)}
    $arguments=$action[0].Arguments
    $address='127.0.0.1';if($arguments -match '-(?:BindAddress|ListenAddress)\s+"?([0-9a-fA-F.:]+)"?'){$address=$Matches[1]}
    $port=$item.Port;if($arguments -match '-Port\s+(\d+)'){$port=[int]$Matches[1]}
    $url='http://'+$address+':'+$port
    $urls=if($item.Id -eq 'code'){@('python','julia','rust','hardware','renderer') | ForEach-Object {$url+'/'+$_+'/healthz'}}elseif($item.Id -eq 'voice'){@($url+'/status')}else{@($url+'/healthz')}
    $services+=[ordered]@{Id=$item.Id;Name=$item.Name;TaskName=$item.Task;Execute=$action[0].Execute;Arguments=$arguments;WorkingDirectory=$action[0].WorkingDirectory;LogDirectory=(Join-Path $root $item.Log);HealthUrls=@($urls)}
}
# Keep additional container services and the console-free local reader tunnel.
foreach($service in @($previous.Services)){
    if($service.ControlMode -in @('docker-compose','ssh-tunnel') -and $service.Id -notin @($services | ForEach-Object {$_.Id})){$services+=$service}
}
if(-not $services.Count){throw 'Install at least one reader service startup task first.'}
$compiler=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$sourceHash=(Get-FileHash -LiteralPath (Join-Path $root 'tools\ServiceTray.cs') -Algorithm SHA256).Hash.Substring(0,12).ToLowerInvariant()
$exe=Join-Path $runtime ('ReadingAssistantTray-'+$sourceHash+'.exe')
if(-not (Test-Path -LiteralPath $exe)){
    & $compiler /nologo /target:winexe /optimize+ "/out:$exe" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll (Join-Path $root 'tools\ServiceTray.cs')
    if($LASTEXITCODE -ne 0){throw 'Tray compilation failed.'}
}
$next=@{Root=$root;Services=@($services);TrayExecutable=$exe}
if($previous.DockerStartup){$next.DockerStartup=$previous.DockerStartup}
if($EnableDockerStartup){
    $containerNames=@()
    foreach($project in @('reading-code-service','reading-voice','reading-ocr','reading-asr')){
        $found=@(& docker --context desktop-linux ps --filter ('label=com.docker.compose.project='+$project) --format '{{.Names}}')
        if($LASTEXITCODE -ne 0){throw 'Start Docker and the desired assistant containers before enabling tray startup.'}
        $containerNames+=@($found | Where-Object {$_})
    }
    $next.DockerStartup=@{Enabled=$true;DelaySeconds=30;Attempts=3;RetryDelaySeconds=15;StartTimeoutSeconds=90;ProbeTimeoutSeconds=8;ContainerNames=@($containerNames|Sort-Object -Unique)}
}
[IO.File]::WriteAllText($configPath,($next|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))
foreach($service in $services){
    if($service.ControlMode -eq 'docker-compose' -and -not $service.TaskName){continue}
    $args='--job "'+$configPath+'" '+$service.Id
    Set-ScheduledTask -TaskName $service.TaskName -Action (New-ScheduledTaskAction -Execute $exe -Argument $args -WorkingDirectory $root) | Out-Null
    if($service.Id -eq 'code' -and $next.DockerStartup.Enabled){Disable-ScheduledTask -TaskName $service.TaskName | Out-Null}
}
$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user;$trigger.Delay='PT10S'
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Description $description -Action (New-ScheduledTaskAction -Execute $exe -Argument ('--tray "'+$configPath+'"') -WorkingDirectory $root) -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Host ('Installed console-free startup and one tray icon. Backup: '+$backup)
if($StartNow){
    if($oldTray -and $oldTray.State -eq 'Running'){
        $oldUi=@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -eq $oldTray.Actions.Execute -and $_.CommandLine.Contains('--tray "'+$configPath+'"')} | ForEach-Object {Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue})
        Stop-ScheduledTask -TaskName $taskName
        foreach($process in $oldUi){if(-not $process.WaitForExit(5000)){throw 'The old tray UI is still exiting. Existing services were not stopped.'}}
    }
    Start-ScheduledTask -TaskName $taskName
}
