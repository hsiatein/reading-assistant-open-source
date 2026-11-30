#requires -Version 5.1
param([string]$EnvFile, [switch]$Build)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $EnvFile) { $EnvFile = Join-Path $root 'runtime\asr-container\asr.env' }
if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
    throw 'Create runtime/asr-container/asr.env from asr-container/asr.env.example first.'
}
$envPath = (Resolve-Path -LiteralPath $EnvFile).Path
$composePath = Join-Path $root 'compose.asr.yaml'
$arguments = @('--context','desktop-linux','compose','--env-file',$envPath,'-f',$composePath,'up','-d')
if ($Build) { $arguments += '--build' } else { $arguments += '--no-build' }
& docker @arguments
if ($LASTEXITCODE -ne 0) { throw 'ASR startup failed. Check Docker Desktop and the model path.' }
Write-Output 'ASR starts in the background; no persistent console is needed.'
