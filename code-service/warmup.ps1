param([string]$BaseUrl = 'http://127.0.0.1:19888')
$ErrorActionPreference = 'Stop'
$headers = @{ 'X-Book-Assistant' = '1' }

function Invoke-CodeApi([string]$Path, $Body = $null, [int]$Timeout = 15) {
    $request = @{ Uri = $BaseUrl.TrimEnd('/') + $Path; Headers = $headers; TimeoutSec = $Timeout; UseBasicParsing = $true }
    if ($null -ne $Body) {
        $request.Method = 'Post'
        $request.ContentType = 'application/json; charset=utf-8'
        $request.Body = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 8 -Compress))
    }
    Invoke-RestMethod @request
}

function Get-StatusCode($ErrorRecord) {
    if ($ErrorRecord.Exception.Response) { return [int]$ErrorRecord.Exception.Response.StatusCode }
    return 0
}

function Warm-Language([string]$Language, [string]$Code, [string]$AnalysisCode, [int]$Column) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $health = Invoke-CodeApi "/$Language/healthz"
    if (-not $health.ready) { throw "$Language is not ready." }
    Write-Host "${Language}: healthy; loading common libraries."
    $session = $null
    $finished = $false
    try {
        try { $session = Invoke-CodeApi "/$Language/sessions" @{ code = $Code; mode = 'run'; breakpoints = @() } }
        catch {
            # A manual restart must never stop an active run or paused debugger.
            if ((Get-StatusCode $_) -eq 409) {
                Write-Host "${Language}: an existing session is active; warmup skipped."
                return
            }
            throw
        }
        $deadline = (Get-Date).AddSeconds(150)
        do {
            $state = Invoke-CodeApi "/$Language/sessions/$($session.id)"
            if ($state.state -eq 'finished') { $finished = $true; break }
            if ($state.state -in @('error', 'expired', 'stopped')) { throw "$Language warmup failed: $($state.output) $($state.detail)" }
            Start-Sleep -Milliseconds 500
        } while ((Get-Date) -lt $deadline)
        if (-not $finished) { throw "$Language warmup timed out." }
        if ($state.output -notmatch 'dependencies-ready') { throw "$Language dependency check did not complete." }
        if ($Language -in @('julia', 'rust') -and -not $state.figures) { throw "$Language plot warmup produced no image." }
        try {
            $analysis = Invoke-CodeApi "/$Language/analysis" @{ code = $AnalysisCode; kind = 'complete'; line = 2; column = $Column } -Timeout 115
            if ($analysis.unavailable -or -not $analysis.items) { throw "$Language IntelliSense warmup returned no completions." }
        } catch {
            if ((Get-StatusCode $_) -in @(409, 429)) { Write-Host "${Language}: editor is busy; IntelliSense warmup skipped." }
            else { throw }
        }
        Write-Host "${Language}: dependencies and IntelliSense ready in $([math]::Round($clock.Elapsed.TotalSeconds, 1)) seconds."
    } finally {
        if ($session -and -not $finished) {
            try { Invoke-CodeApi "/$Language/sessions/$($session.id)/command" @{ action = 'stop' } | Out-Null }
            catch { Write-Warning "Could not clean up this warmup session: $($_.Exception.Message)" }
        }
    }
}

# Warm file caches and the language server. Each user script still runs in a fresh
# isolated process; imports are not injected into the reader's blank editor.
$pythonCode = @'
import numpy as np
import pandas as pd
import scipy.linalg
import sympy
import sklearn
import networkx
import jedi
assert np.allclose(scipy.linalg.solve([[2., 0.], [0., 3.]], [4., 9.]), [2., 3.])
assert pd.DataFrame({'x': [1, 2, 3]})['x'].sum() == 6
assert sympy.expand((sympy.Symbol('x') + 1)**2).has(sympy.Symbol('x'))
print('dependencies-ready: NumPy, pandas, SciPy, SymPy, scikit-learn, NetworkX, Jedi')
'@
$juliaCode = @'
using LinearAlgebra, SparseArrays, Statistics, Random
using DataFrames, CSV, FFTW, Optim, QuadGK, Roots, SpecialFunctions, Plots
import DebugAdapter
@assert norm([3.0 1.0; 1.0 2.0] * ([3.0 1.0; 1.0 2.0] \ [9.0, 8.0]) - [9.0, 8.0]) < 1e-10
@assert sum(CSV.read(IOBuffer("x\n1\n2\n"), DataFrame).x) == 3
@assert abs(fft([1.0, 1.0])[1] - 2) < 1e-10
@assert abs(quadgk(sin, 0, pi)[1] - 2) < 1e-8
@assert abs(find_zero(x -> x^2 - 2, 1.0) - sqrt(2)) < 1e-8
display(plot([0.0, 1.0], [0.0, 1.0]; legend=false, size=(320, 180)))
println("dependencies-ready: Julia numerics, tables, plotting, DebugAdapter")
'@
Warm-Language 'python' $pythonCode "import numpy as np`nnp.arr" 6
Warm-Language 'julia' $juliaCode "using LinearAlgebra`nnor" 3

$rustCode = @'
use nalgebra::{Matrix2, Vector2};
use ndarray::array;
use plotters::prelude::*;
use rand::Rng;
use itertools::Itertools;
use rayon::prelude::*;
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let a = Matrix2::new(3.0, 1.0, 1.0, 2.0);
    let b = Vector2::new(9.0, 8.0);
    let x = a.lu().solve(&b).unwrap();
    assert!((a*x-b).norm() < 1e-10);
    assert_eq!(array![1,2,3].sum(), 6);
    assert_eq!([1,1,2].into_iter().unique().count(), 2);
    assert_eq!((1_i64..=1000).into_par_iter().map(|x|x*x).sum::<i64>(),333833500);
    let _: u32 = rand::thread_rng().r#gen();
    assert!(regex::Regex::new("42")?.is_match(&serde_json::json!({"x":42}).to_string()));
    let mut planner = rustfft::FftPlanner::<f64>::new();
    let mut buffer = vec![num_complex::Complex::new(1.0, 0.0); 2];
    planner.plan_fft_forward(2).process(&mut buffer);
    assert!((buffer[0].re-2.0).abs() < 1e-10);
    let area = BitMapBackend::new("figures/1.png", (320,180)).into_drawing_area();
    area.fill(&WHITE)?;
    area.draw(&PathElement::new(vec![(0,170),(310,10)], RED))?;
    area.present()?;
    println!("dependencies-ready: Rust numerics, JSON, FFT, Plotters");
    Ok(())
}
'@
Warm-Language 'rust' $rustCode "fn main() {}`nuse std::col" 12

$hardware = Invoke-CodeApi '/hardware/healthz'
$renderer = Invoke-CodeApi '/renderer/healthz'
if (-not $renderer.ready) { throw 'The local renderer is not ready.' }
if (-not $hardware.ready) { throw 'Hardware laboratory is not ready.' }
Write-Host ('Hardware: CircuitJS, Renode, OpenModelica and Verilator are installed offline. ' + $hardware.tools.modelica)
