# Shared state/locking for the tray, Docker bootstrap and GPU group controls.
function Test-GpuService($Service) {
    if($Service.ControlMode -ne 'docker-compose'){return $false}
    if($null -ne $Service.UsesGpu){return $Service.UsesGpu -eq $true}
    return $Service.Id -in @('voice','ocr','asr')
}
function New-GpuMutex([string]$Root) {
    $sha=[Security.Cryptography.SHA256]::Create()
    try {$key=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($Root).ToLowerInvariant())))).Replace('-','').Substring(0,16)} finally {$sha.Dispose()}
    return [Threading.Mutex]::new($false,('Local\ReadingAssistant-GpuControl-'+$key))
}
function Get-GpuStatePath([string]$Root){return (Join-Path $Root 'runtime\tray\gpu-services.json')}
function Read-GpuState([string]$Root) {
    $path=Get-GpuStatePath $Root
    if(-not (Test-Path -LiteralPath $path)){return [pscustomobject]@{Version=1;Paused=$false;Phase='active';Entries=@();Held=@();Errors=@();Updated=''}}
    $state=Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
    if($state.Version -ne 1 -or $state.Paused -isnot [bool] -or $null -eq $state.Entries){throw 'GPU state is invalid; restore its backup before controlling services.'}
    foreach($entry in @($state.Entries)){
        if($entry.ContainerId -notmatch '^[a-f0-9]{64}$' -or $entry.Name -notmatch '^[a-zA-Z0-9][a-zA-Z0-9_.-]*$' -or -not $entry.ServiceId){throw 'GPU container snapshot is invalid.'}
    }
    if($null -eq $state.Held){$state|Add-Member -NotePropertyName Held -NotePropertyValue @() -Force}
    return $state
}
function Write-GpuState([string]$Root,$State) {
    $path=Get-GpuStatePath $Root
    New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
    $State.Updated=(Get-Date).ToString('o')
    $temp=$path+'.'+[Guid]::NewGuid().ToString('N')+'.tmp'
    try {
        [IO.File]::WriteAllText($temp,($State|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
        if(Test-Path -LiteralPath $path){[IO.File]::Replace($temp,$path,$path+'.previous')}else{[IO.File]::Move($temp,$path)}
    } finally {if(Test-Path -LiteralPath $temp){Remove-Item -LiteralPath $temp}}
}
function Get-GpuHeldNames($Settings,$State) {
    if(-not $State.Paused){return @()}
    $ids=@($Settings.Services|Where-Object {Test-GpuService $_}|ForEach-Object {$_.Id})
    return @(@($State.Entries)+@($State.Held)|Where-Object {$_.ServiceId -in $ids}|ForEach-Object {$_.Name}|Sort-Object -Unique)
}
function Assert-GpuServiceNotHeld($Settings,[string]$ServiceId) {
    $state=Read-GpuState $Settings.Root
    if($state.Paused -and $ServiceId -in @($state.Entries|ForEach-Object {$_.ServiceId})){
        throw 'This GPU service was stopped to release VRAM. Use Restore GPU services first.'
    }
}
