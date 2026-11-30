#requires -Version 5.1
param([Parameter(Mandatory=$true)][string]$Config)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'gpu-state.ps1')
$settings=Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
if(-not $settings.DockerStartup.Enabled){throw 'Docker startup is not enabled in this tray configuration.'}
$options=$settings.DockerStartup
$root=[IO.Path]::GetFullPath($settings.Root)
$runtime=Join-Path $root 'runtime\tray'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
$statusPath=Join-Path $runtime 'docker-startup.json'
$sha=[Security.Cryptography.SHA256]::Create()
try {$key=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($root.ToLowerInvariant())))).Replace('-','').Substring(0,16)} finally {$sha.Dispose()}
$mutex=[Threading.Mutex]::new($false,('Local\ReadingAssistant-DockerStartup-'+$key))
$owned=$false
$gpuMutex=$null;$gpuOwned=$false
$exitCode=0

function Write-StartupState([string]$State,[string]$Detail,[int]$Attempt=0){
    $data=@{state=$State;detail=$Detail;attempt=$Attempt;updated=(Get-Date).ToString('o')}
    [IO.File]::WriteAllText($statusPath,($data|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
    Write-Output ('[{0}] {1}: {2}' -f (Get-Date -Format o),$State,$Detail)
}
function Read-Limit([string]$Name,[int]$Default,[int]$Min,[int]$Max){
    $value=$options.$Name
    if($null -eq $value){return $Default}
    $number=[int]$value
    if($number -lt $Min -or $number -gt $Max){throw ('Invalid startup limit: '+$Name)}
    return $number
}
function Invoke-Hidden([string]$Executable,[string]$Arguments,[int]$TimeoutSeconds,[string]$WorkingDirectory){
    $info=[Diagnostics.ProcessStartInfo]::new()
    $info.FileName=$Executable;$info.Arguments=$Arguments;$info.WorkingDirectory=$WorkingDirectory
    $info.UseShellExecute=$false;$info.CreateNoWindow=$true
    $info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true;$info.RedirectStandardInput=$true
    $process=[Diagnostics.Process]::new();$process.StartInfo=$info
    try {
        [void]$process.Start();$process.StandardInput.Close()
        $stdout=$process.StandardOutput.ReadToEndAsync();$stderr=$process.StandardError.ReadToEndAsync()
        if(-not $process.WaitForExit($TimeoutSeconds*1000)){
            # Terminate only our CLI process, never Docker, WSL, or the container tree.
            $process.Kill();[void]$process.WaitForExit(3000)
            return @{Code=124;Out='';Error=('Command timed out after '+$TimeoutSeconds+' seconds')}
        }
        if(-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdout,$stderr),3000)){
            return @{Code=124;Out='';Error='Command output did not close'}
        }
        return @{Code=$process.ExitCode;Out=$stdout.Result;Error=$stderr.Result}
    } finally {$process.Dispose()}
}
function Test-DockerReady {
    $probe=Invoke-Hidden $docker '--context desktop-linux info --format {{.OSType}}' $probeTimeout $root
    return ($probe.Code -eq 0 -and $probe.Out.Trim() -eq 'linux')
}
try {
    try {$owned=$mutex.WaitOne(0)} catch [Threading.AbandonedMutexException] {$owned=$true}
    if(-not $owned){Write-Output 'Docker startup is already in progress.';exit 0}
    $attempts=Read-Limit 'Attempts' 3 1 5
    $retryDelay=Read-Limit 'RetryDelaySeconds' 15 0 120
    $startTimeout=Read-Limit 'StartTimeoutSeconds' 90 1 300
    $probeTimeout=Read-Limit 'ProbeTimeoutSeconds' 8 1 30
    $docker=if($options.DockerExecutable){$options.DockerExecutable}else{Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe'}
    if(-not (Test-Path -LiteralPath $docker)){throw 'Docker CLI is missing.'}
    Write-StartupState 'checking' 'Checking the existing Linux engine.'
    $ready=Test-DockerReady
    for($attempt=1;-not $ready -and $attempt -le $attempts;$attempt++){
        Write-StartupState 'starting' ('Starting Docker Desktop; attempt '+$attempt+' of '+$attempts) $attempt
        $start=Invoke-Hidden $docker ('desktop start --timeout '+$startTimeout) ($startTimeout+5) $root
        if($start.Out.Trim()){Write-Output $start.Out.Trim()}
        if($start.Error.Trim()){Write-Output $start.Error.Trim()}
        $ready=Test-DockerReady
        if(-not $ready -and $attempt -lt $attempts){
            Write-StartupState 'retrying' ('Waiting '+$retryDelay+' seconds before retry.') $attempt
            Start-Sleep -Seconds $retryDelay
            $ready=Test-DockerReady
        }
    }
    if(-not $ready){throw 'Docker Linux engine did not become ready. Inspect docker-startup logs; no running engine was forcibly restarted.'}
    $containers=@($options.ContainerNames | Where-Object {$_})
    $gpuMutex=New-GpuMutex $root
    try {$gpuOwned=$gpuMutex.WaitOne(0)} catch [Threading.AbandonedMutexException] {$gpuOwned=$true}
    if(-not $gpuOwned){throw 'GPU services are being controlled. Retry Docker startup when that operation completes.'}
    $gpuState=Read-GpuState $root
    $heldNames=@(Get-GpuHeldNames $settings $gpuState)
    if($heldNames.Count){Write-Output ('Preserving released GPU services: '+($heldNames -join ', '))}
    $containers=@($containers|Where-Object {$_ -notin $heldNames})
    if($containers.Count){
        foreach($name in $containers){if($name -notmatch '^[a-zA-Z0-9][a-zA-Z0-9_.-]*$'){throw 'Invalid configured container name'}}
        Write-StartupState 'restoring' ('Ensuring '+$containers.Count+' configured assistant containers are running.')
        $restore=Invoke-Hidden $docker ('--context desktop-linux start '+($containers -join ' ')) 90 $root
        if($restore.Out.Trim()){Write-Output $restore.Out.Trim()}
        if($restore.Code -ne 0){throw ('Could not restore configured containers: '+$restore.Error.Trim())}
    }
    $gpuMutex.ReleaseMutex();$gpuOwned=$false
    $code=@($settings.Services | Where-Object {$_.Id -eq 'code'})
    if($code.Count -eq 1){
        Write-StartupState 'warming' 'Docker is ready; waiting for restored services and warming dependencies.'
        $warm=Invoke-Hidden $code[0].Execute $code[0].Arguments 600 $code[0].WorkingDirectory
        if($warm.Out.Trim()){Write-Output $warm.Out.Trim()}
        if($warm.Error.Trim()){Write-Output $warm.Error.Trim()}
        if($warm.Code -ne 0){throw 'Docker is running, but dependency warmup failed. Inspect the startup log.'}
    }
    Write-StartupState 'ready' 'Docker and dependency warmup are ready.'
} catch {
    Write-StartupState 'failed' $_.Exception.Message
    $exitCode=1
} finally {
    if($gpuOwned){$gpuMutex.ReleaseMutex()}
    if($gpuMutex){$gpuMutex.Dispose()}
    if($owned){$mutex.ReleaseMutex()}
    $mutex.Dispose()
}
exit $exitCode
