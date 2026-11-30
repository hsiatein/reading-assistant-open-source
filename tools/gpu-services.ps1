#requires -Version 5.1
param([Parameter(Mandatory=$true)][string]$Config,[Parameter(Mandatory=$true)][ValidateSet('release','restore')][string]$Action)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'gpu-state.ps1')
$settings=Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
$root=[IO.Path]::GetFullPath($settings.Root)
$docker=if($settings.DockerStartup.DockerExecutable){$settings.DockerStartup.DockerExecutable}else{Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe'}
$services=@($settings.Services|Where-Object {Test-GpuService $_})
$mutex=New-GpuMutex $root
$owned=$false;$code=0;$state=$null

function Invoke-GpuDocker([string[]]$Arguments,[int]$TimeoutSeconds=20) {
    foreach($arg in $Arguments){if($arg -match '["\r\n\x00]' -or $arg.EndsWith('\')){throw 'Invalid Docker argument.'}}
    $info=[Diagnostics.ProcessStartInfo]::new()
    $info.FileName=$docker;$info.Arguments=(@('--context','desktop-linux')+$Arguments|ForEach-Object {'"'+$_+'"'}) -join ' '
    $info.WorkingDirectory=$root;$info.UseShellExecute=$false;$info.CreateNoWindow=$true
    $info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
    $process=[Diagnostics.Process]::new();$process.StartInfo=$info
    try {
        [void]$process.Start();$process.StandardInput.Close()
        $out=$process.StandardOutput.ReadToEndAsync();$err=$process.StandardError.ReadToEndAsync()
        if(-not $process.WaitForExit($TimeoutSeconds*1000)){
            $process.Kill();[void]$process.WaitForExit(3000)
            throw 'Docker command timed out; the saved restore snapshot was retained.'
        }
        if(-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($out,$err),3000)){throw 'Docker output did not close.'}
        if($process.ExitCode -ne 0){throw ('Docker failed: '+$err.Result.Trim())}
        return $out.Result
    } finally {$process.Dispose()}
}
function Inspect-GpuContainer([string]$Id) {
    if($Id -notmatch '^[a-f0-9]{64}$'){throw 'Invalid container ID.'}
    $items=@((Invoke-GpuDocker @('inspect',$Id))|ConvertFrom-Json)
    if($items.Count -ne 1 -or $items[0].Id -ne $Id){throw 'Container identity changed.'}
    return $items[0]
}
function Assert-GpuIdentity($Container,$Service,$Entry=$null) {
    $labels=$Container.Config.Labels
    if($labels.'com.docker.compose.service' -ne $Service.ComposeService -or -not $labels.'com.docker.compose.project'){
        throw 'Container is not the configured Compose service.'
    }
    if($Entry -and ($labels.'com.docker.compose.project' -ne $Entry.Project -or $Container.Name.TrimStart('/') -ne $Entry.Name)){
        throw 'Container no longer matches the saved snapshot.'
    }
    $hasDevice=@($Container.HostConfig.Devices|Where-Object {$_.PathOnHost -match '/dev/(dxg|kfd|dri)(/|$)'}).Count -gt 0
    $hasRequest=@($Container.HostConfig.DeviceRequests|Where-Object {(@($_.Capabilities|ForEach-Object {$_}) -contains 'gpu') -or $_.Driver -eq 'nvidia'}).Count -gt 0
    if(-not $hasDevice -and -not $hasRequest){throw 'Container has no configured GPU device; refusing to control it as a GPU service.'}
}
try {
    try {$owned=$mutex.WaitOne(0)} catch [Threading.AbandonedMutexException] {$owned=$true}
    if(-not $owned){throw 'Another GPU/container control is in progress. Try again shortly.'}
    if(-not $services.Count){throw 'No GPU container services are configured.'}
    $state=Read-GpuState $root
    $failures=@()
    if($Action -eq 'release'){
        # Discover the entire selection before stopping anything, then persist
        # each running identity before sending any stop command.
        $entries=@($state.Entries);$held=@()
        foreach($service in $services){
            $compose=(Resolve-Path -LiteralPath $service.ComposeFile).Path
            $envFile=(Resolve-Path -LiteralPath $service.ComposeEnvFile).Path
            if($service.ComposeService -notmatch '^[a-zA-Z0-9][a-zA-Z0-9_.-]*$'){throw 'Invalid Compose service.'}
            $ids=(Invoke-GpuDocker @('compose','--env-file',$envFile,'-f',$compose,'ps','-a','-q',$service.ComposeService)).Trim() -split '\s+'
            foreach($id in @($ids|Where-Object {$_})){
                $container=Inspect-GpuContainer $id
                Assert-GpuIdentity $container $service
                $held += [pscustomobject]@{ServiceId=$service.Id;Name=$container.Name.TrimStart('/')}
                if($container.State.Running -and $id -notin @($entries|ForEach-Object {$_.ContainerId})){
                    $entries += [pscustomobject]@{ServiceId=$service.Id;ContainerId=$id;Name=$container.Name.TrimStart('/');Project=$container.Config.Labels.'com.docker.compose.project';Stopped=$false}
                }
            }
        }
        $state.Entries=@($entries);$state.Held=@($held);$state.Paused=$true;$state.Phase='releasing';$state.Errors=@()
        Write-GpuState $root $state
        foreach($entry in @($state.Entries)){
            try {
                $service=@($services|Where-Object {$_.Id -eq $entry.ServiceId})
                if($service.Count -ne 1){throw 'GPU service configuration changed.'}
                $container=Inspect-GpuContainer $entry.ContainerId
                Assert-GpuIdentity $container $service[0] $entry
                if($container.State.Running){[void](Invoke-GpuDocker @('stop','--time','30',$entry.ContainerId) 45)}
                $container=Inspect-GpuContainer $entry.ContainerId
                if($container.State.Running){throw 'Container is still running.'}
                $entry.Stopped=$true
                Write-GpuState $root $state
                Write-Output ('Stopped '+$entry.Name)
            } catch {$failures+=($entry.Name+': '+$_.Exception.Message)}
        }
        $state.Phase=if($failures.Count){'release-failed'}else{'paused'}
    } else {
        $state.Phase='restoring';$state.Errors=@()
        Write-GpuState $root $state
        foreach($entry in @($state.Entries)){
            try {
                $service=@($services|Where-Object {$_.Id -eq $entry.ServiceId})
                if($service.Count -ne 1){throw 'GPU service configuration changed.'}
                $container=Inspect-GpuContainer $entry.ContainerId
                Assert-GpuIdentity $container $service[0] $entry
                if(-not $container.State.Running){[void](Invoke-GpuDocker @('start',$entry.ContainerId) 60)}
                $container=Inspect-GpuContainer $entry.ContainerId
                if(-not $container.State.Running){throw 'Container failed to start.'}
                $state.Entries=@($state.Entries|Where-Object {$_.ContainerId -ne $entry.ContainerId})
                Write-GpuState $root $state
                Write-Output ('Started '+$entry.Name+'; model warmup may still be running.')
            } catch {$failures+=($entry.Name+': '+$_.Exception.Message)}
        }
        $state.Paused=@($state.Entries).Count -gt 0
        if(-not $state.Paused){$state.Held=@()}
        $state.Phase=if($failures.Count){'restore-failed'}else{'active'}
    }
    $state.Errors=@($failures);Write-GpuState $root $state
    if($failures.Count){throw ($failures -join [Environment]::NewLine)}
    Write-Output ('GPU action completed: '+$Action)
} catch {
    Write-Error -Message $_.Exception.Message -ErrorAction Continue
    $code=1
} finally {
    if($owned){$mutex.ReleaseMutex()}
    $mutex.Dispose()
}
exit $code
