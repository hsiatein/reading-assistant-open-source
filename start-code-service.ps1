param(
    [string]$BindAddress = '127.0.0.1',
    [ValidateRange(1, 65535)][int]$Port = 19888,
    [switch]$Rebuild,
    [switch]$NoBuild,
    [switch]$SkipWarmup,
    [switch]$WarmupOnly,
    [string]$LogFile = ''
)
$ErrorActionPreference = 'Stop'
$lock = New-Object System.Threading.Mutex($false, "Local\ReadingAssistant-CodeService-$Port")
$locked = $false
$transcribing = $false
$exitCode = 0

function Get-DockerEngine {
    # Windows PowerShell 5 treats native stderr as an error record, even with 2>$null.
    $ErrorActionPreference = 'Continue'
    $kind = (& $script:dockerExe info --format '{{.OSType}}' 2>$null | Out-String).Trim()
    if ($LASTEXITCODE -eq 0) { return $kind }
    return ''
}

function Invoke-DockerCompose([string[]]$Arguments) {
    $ErrorActionPreference = 'Continue'
    & $script:dockerExe compose -f (Join-Path $PSScriptRoot 'compose.code.yaml') @Arguments 2>&1 |
        ForEach-Object { Write-Host "$_" }
    if ($LASTEXITCODE -ne 0) {
        throw 'Code service startup failed. Run start-code-service.ps1 -Rebuild to install or rebuild missing images.'
    }
}

try {
    try { $locked = $lock.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { Write-Host 'Code service startup is already in progress.'; exit 0 }
    if ($LogFile) {
        $LogFile = [IO.Path]::GetFullPath($LogFile)
        New-Item -ItemType Directory -Path (Split-Path -Parent $LogFile) -Force | Out-Null
        if ((Test-Path -LiteralPath $LogFile) -and (Get-Item -LiteralPath $LogFile).Length -gt 2MB) {
            Move-Item -LiteralPath $LogFile -Destination "$LogFile.previous" -Force
        }
        Start-Transcript -LiteralPath $LogFile -Append | Out-Null
        $transcribing = $true
    }
    Write-Host "[$(Get-Date -Format o)] $(if ($WarmupOnly) { 'Waiting for Docker Desktop and automatically restored services; warmup only.' } else { 'Starting Docker and code services.' })"
    if ($Rebuild -and $NoBuild) { throw 'Rebuild and NoBuild cannot be used together.' }
    if ($WarmupOnly -and $Rebuild) { throw 'WarmupOnly does not build or start containers.' }
    Set-Location -LiteralPath $PSScriptRoot
    $dockerCommand = Get-Command docker.exe -ErrorAction SilentlyContinue
    $script:dockerExe = if ($dockerCommand) { $dockerCommand.Source } else {
        Join-Path $env:ProgramFiles 'Docker/Docker/resources/bin/docker.exe'
    }
    if (-not (Test-Path -LiteralPath $script:dockerExe)) { throw 'Install Docker Desktop with Linux containers first.' }
    $kind = Get-DockerEngine
    if (-not $kind) {
        if (-not $WarmupOnly) {
            $desktop = Join-Path $env:ProgramFiles 'Docker/Docker/Docker Desktop.exe'
            if (-not (Test-Path -LiteralPath $desktop)) { throw 'Start Docker before running this script.' }
            if (-not (Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue)) {
                Start-Process -FilePath $desktop -WindowStyle Hidden
            }
        }
        $deadline = (Get-Date).AddMinutes(5)
        while (-not $kind -and (Get-Date) -lt $deadline) {
            Start-Sleep -Seconds 3
            $kind = Get-DockerEngine
        }
        if (-not $kind) { throw 'Docker did not become ready within five minutes. Check Docker Desktop, then retry.' }
    }
    if ($kind -ne 'linux') { throw 'The code service requires Docker Linux containers.' }
    $probeHost = if ($BindAddress -eq '0.0.0.0') { '127.0.0.1' } elseif ($BindAddress -eq '::') { '[::1]' } else { $BindAddress }
    if ($WarmupOnly) {
        $deadline = (Get-Date).AddMinutes(2)
        do {
            $ready = $true
            foreach ($language in @('python','julia','rust','hardware','renderer')) {
                try {
                    $health = Invoke-RestMethod -Uri "http://${probeHost}:$Port/$language/healthz" -Headers @{ 'X-Book-Assistant' = '1' } -TimeoutSec 3 -UseBasicParsing
                    if (-not $health.ready) { $ready = $false; break }
                } catch { $ready = $false; break }
            }
            if ($ready) { break }
            Start-Sleep -Seconds 3
        } while ((Get-Date) -lt $deadline)
        if (-not $ready) { throw 'Services are not ready. This warmup task does not start stopped containers; start them manually if needed.' }
    } else {
        $env:CODE_BIND = $BindAddress
        $env:CODE_PORT = [string]$Port
        $composeArgs = @('up', '-d', '--wait', '--wait-timeout', '120')
        if ($Rebuild) { $composeArgs += '--build' }
        if ($NoBuild) { $composeArgs += @('--no-build', '--pull', 'never') }
        Invoke-DockerCompose -Arguments $composeArgs
    }
    if (-not $SkipWarmup) {
        & (Join-Path $PSScriptRoot 'code-service/warmup.ps1') -BaseUrl "http://${probeHost}:$Port"
    }
    Write-Host "[$(Get-Date -Format o)] READY: Python, Julia, Rust, exercise kernels, hardware and renderer at port $Port."
} catch {
    Write-Host "[$(Get-Date -Format o)] FAILED: $($_.Exception.Message)"
    $exitCode = 1
} finally {
    if ($transcribing) { Stop-Transcript | Out-Null }
    if ($locked) { $lock.ReleaseMutex() }
    $lock.Dispose()
}
exit $exitCode
