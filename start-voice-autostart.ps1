param([Parameter(Mandatory)][string]$PythonPath, [string]$ProfilePath = '',
      [string]$BindAddress = '127.0.0.1', [int]$Port = 19887, [int]$EnginePort = 19886, [string]$FFmpegPath = 'ffmpeg')
$ErrorActionPreference = 'Stop'
$transcribing = $false
$result = 0
try {
    if (-not $ProfilePath) { $ProfilePath = Join-Path $PSScriptRoot 'voice/profile.json' }
    if (-not (Test-Path -LiteralPath $PythonPath)) { throw 'Configure the Python executable from the GPT-SoVITS environment.' }
    if (-not (Test-Path -LiteralPath $ProfilePath)) { throw 'Create a local voice profile first; see docs/gpt-sovits.md.' }
    $runtimeDirectory = Join-Path $PSScriptRoot 'voice/.runtime'
    New-Item -ItemType Directory -Path $runtimeDirectory -Force | Out-Null
    $logPath = Join-Path $runtimeDirectory 'startup.log'
    if ((Test-Path -LiteralPath $logPath) -and (Get-Item -LiteralPath $logPath).Length -gt 2MB) { Move-Item -LiteralPath $logPath -Destination ($logPath+'.previous') -Force }
    Start-Transcript -LiteralPath $logPath -Append | Out-Null
    $transcribing = $true
    $response = $null
    $reader = $null
    $ready = $false
    try {
        $request = [Net.HttpWebRequest]::Create("http://${BindAddress}:$Port/status")
        $request.Proxy = $null; $request.Timeout = 3000; $request.ReadWriteTimeout = 3000
        $response = $request.GetResponse(); $reader = [IO.StreamReader]::new($response.GetResponseStream())
        $ready = ($reader.ReadToEnd() | ConvertFrom-Json).ready
    } catch {} finally { if ($reader) { $reader.Dispose() }; if ($response) { $response.Dispose() } }
    if ($ready) { Write-Host 'Voice bridge is already ready.' }
    else {
        $env:PYTHONUTF8 = '1'; $env:PYTHONIOENCODING = 'utf-8'; $env:PYTHONDONTWRITEBYTECODE = '1'
        & $PythonPath -s -u (Join-Path $PSScriptRoot 'voice/start.py') --profile $ProfilePath --python $PythonPath --host $BindAddress --port $Port --engine-port $EnginePort --ffmpeg $FFmpegPath
        if ($LASTEXITCODE -ne 0) { throw 'Voice service exited. Inspect voice/.runtime/engine.log.' }
    }
} catch { Write-Host ('FAILED: '+$_.Exception.Message); $result = 1 }
finally { if ($transcribing) { Stop-Transcript | Out-Null } }
exit $result
