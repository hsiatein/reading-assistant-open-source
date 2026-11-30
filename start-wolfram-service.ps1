param(
    [Parameter(Mandatory=$true)][string]$KernelPath,
    [string]$PythonPath = 'python',
    [string]$ListenAddress = '127.0.0.1',
    [ValidateRange(1,65535)][int]$Port = 19889,
    [string]$AllowPeer = ''
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $KernelPath -PathType Leaf)) { throw 'Wolfram kernel was not found.' }
$address = [Net.IPAddress]::Parse($ListenAddress)
if ($address.Equals([Net.IPAddress]::Any) -or $address.Equals([Net.IPAddress]::IPv6Any)) { throw 'Bind to a specific local IP address.' }
if ($AllowPeer) { $null = [Net.IPAddress]::Parse($AllowPeer) }
$pythonCommand = (Get-Command $PythonPath -ErrorAction Stop).Source
$stateDirectory = Join-Path $PSScriptRoot '.state\wolfram-pc'
New-Item -ItemType Directory -Force -Path $stateDirectory | Out-Null
$lock = New-Object Threading.Mutex($false, ('Local\ReadingAssistantWolfram-' + $Port))
$acquired = $false
try {
    try { $acquired = $lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (-not $acquired) { Write-Host 'The Wolfram bridge is already running.'; exit 0 }
    $arguments = @((Join-Path $PSScriptRoot 'wolfram-runner\server.py'), '--kernel', $KernelPath,
                   '--data', $stateDirectory, '--bind', $ListenAddress, '--port', [string]$Port, '--parent-pid', [string]$PID)
    if ($AllowPeer) { $arguments += @('--allow-peer', $AllowPeer) }
    $env:PYTHONIOENCODING = 'utf-8'
    & $pythonCommand @arguments
    exit $LASTEXITCODE
} finally {
    if ($acquired) { $lock.ReleaseMutex() }
    $lock.Dispose()
}
