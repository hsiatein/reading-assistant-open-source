param([Parameter(Mandatory=$true)][string]$Config,[ValidateSet('code','voice','wolfram','ocr','asr','reader-local')][string]$ServiceId)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'gpu-state.ps1')
$settings=Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
$service=@($settings.Services | Where-Object {$_.Id -eq $ServiceId})
if($service.Count -ne 1){throw 'Service configuration is missing or ambiguous.'}
if($ServiceId -eq 'code' -and $settings.DockerStartup.Enabled){
    & (Join-Path $settings.Root 'tools\start-docker-from-tray.ps1') -Config $Config
    exit $LASTEXITCODE
}
if($service[0].ControlMode -eq 'docker-compose'){
    $gpuMutex=New-GpuMutex $settings.Root;$gpuOwned=$false
    try {
    try {$gpuOwned=$gpuMutex.WaitOne(0)} catch [Threading.AbandonedMutexException] {$gpuOwned=$true}
    if(-not $gpuOwned){throw 'Another GPU/container action is in progress.'}
    Assert-GpuServiceNotHeld $settings $ServiceId
    $compose=(Resolve-Path -LiteralPath $service[0].ComposeFile).Path
    $envFile=(Resolve-Path -LiteralPath $service[0].ComposeEnvFile).Path
    & docker --context desktop-linux compose --env-file $envFile -f $compose up -d --no-build --force-recreate $service[0].ComposeService
    if($LASTEXITCODE -ne 0){throw 'Container restart failed. Check Docker Desktop.'}
    Write-Output ('Restarted container service '+$service[0].ComposeService)
    } finally {if($gpuOwned){$gpuMutex.ReleaseMutex()};$gpuMutex.Dispose()}
    exit 0
}
$task=Get-ScheduledTask -TaskName $service[0].TaskName -ErrorAction Stop
if($task.Actions.Execute -notin @((Join-Path $settings.Root 'runtime\tray\ReadingAssistantTray.exe'),$settings.TrayExecutable)){throw 'Startup task no longer uses this tray launcher. Reinstall the tray integration first.'}
if($ServiceId -eq 'code'){
    if($task.State -eq 'Running'){Write-Output 'Dependency check is already running.';exit 0}
} else {
    if($task.State -eq 'Running'){Stop-ScheduledTask -TaskName $task.TaskName;Start-Sleep -Seconds 2}
    if($ServiceId -eq 'reader-local') {
        $reportPath=Join-Path $settings.Root 'runtime\tray\reader-local.json'
        if(Test-Path -LiteralPath $reportPath){
            $report=Get-Content -LiteralPath $reportPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if($report.status -eq 'running' -and $report.pid){
                $child=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$report.pid)
                if($child -and $child.ExecutablePath -eq $service[0].Execute -and $child.CommandLine.EndsWith($service[0].Arguments)){
                    Stop-Process -Id $child.ProcessId -ErrorAction SilentlyContinue
                }
            }
        }
    }
    if($ServiceId -eq 'voice') { & (Join-Path $settings.Root 'voice\stop-reading.ps1') }
}
Start-ScheduledTask -TaskName $task.TaskName
Write-Output ('Started '+$task.TaskName)
