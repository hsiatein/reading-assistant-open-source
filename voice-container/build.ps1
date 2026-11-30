param([switch]$SkipGpuBase)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$context=Join-Path $root '.tmp\voice-container-build'
New-Item -ItemType Directory -Force -Path $context,(Join-Path $context 'bridge') | Out-Null
if(-not $SkipGpuBase){
    $deb=Join-Path $context 'rocdxg-roct.deb'
    $sha='28ded1254811192ebace1f76c0227580184af7b27ab2475fb9728295a702d541'
    if(-not (Test-Path -LiteralPath $deb)){
        Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/ROCm/librocdxg/releases/download/v1.2.2/rocdxg-roct_1.2.2_amd64.deb' -OutFile $deb
    }
    if((Get-FileHash -LiteralPath $deb -Algorithm SHA256).Hash.ToLowerInvariant() -ne $sha){throw 'rocdxg package checksum mismatch'}
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Dockerfile.gpu') -Destination (Join-Path $context 'Dockerfile')
    & docker --context desktop-linux build -t reading-voice:rocm10-gpu $context
    if($LASTEXITCODE -ne 0){throw 'GPU image build failed'}
}
foreach($file in @('requirements.txt','constraints.txt','entrypoint.py','probe_gpu.py','engine.py','fast_inference.py','semantic_graph.py','semantic_kernels.py','conditioning.py','g2pw_dedup.py','GPT-SOVITS-LICENSE.txt')){
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination (Join-Path $context $file)
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Dockerfile') -Destination (Join-Path $context 'Dockerfile.voice')
foreach($file in @('cache_client.py','reading_service.py','clarity_trial.py')){
    Copy-Item -LiteralPath (Join-Path $root "voice\$file") -Destination (Join-Path $context "bridge\$file")
}
& docker --context desktop-linux build -t reading-voice:rocm10-candidate -f (Join-Path $context 'Dockerfile.voice') $context
if($LASTEXITCODE -ne 0){throw 'Voice image build failed'}
