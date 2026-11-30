#requires -Version 5.1
param([string]$EnvFile)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $EnvFile) { $EnvFile = Join-Path $root 'runtime\reader-local\reader-local.env' }
if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
    throw 'Copy reader-local/reader-local.env.example to runtime/reader-local/reader-local.env and set READER_UPSTREAM first.'
}
& docker --context desktop-linux compose --env-file (Resolve-Path -LiteralPath $EnvFile).Path -f (Join-Path $root 'compose.reader-local.yaml') up -d
if ($LASTEXITCODE -ne 0) { throw 'Local reader startup failed.' }
Write-Output 'Local reader runs in Docker; no persistent terminal window is needed.'
