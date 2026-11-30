using LinearAlgebra, SparseArrays, Statistics, Random
using DataFrames, CSV, FFTW, Optim, QuadGK, Roots, SpecialFunctions, Plots
import DebugAdapter, LanguageServer, JSON
ENV["GKSwstype"] = "100"
p = plot(0:0.1:1, sin; legend=false)
savefig(p, "/tmp/julia-warmup.png")
rm("/tmp/julia-warmup.png")
# Record the actual resolved versions in the image and in /healthz.
using Pkg
libraries = ["LinearAlgebra", "SparseArrays", "Statistics", "Random"]
for (_, package) in Pkg.dependencies()
    package.is_direct_dep && push!(libraries, package.name * " " * string(package.version))
end
# Bake package symbols into the image so opening IntelliSense does not index the entire environment again.
mkpath("/opt/julia-symbols")
symbols = LanguageServer.SymbolServer.SymbolServerInstance(ENV["JULIA_DEPOT_PATH"], "/opt/julia-symbols")
result = LanguageServer.SymbolServer.getstore(symbols, "/opt/julia-env"; download=false)
result[1] == :success || error("Julia symbol index failed: $(result[1])")
open("/runner/environment.json", "w") do io
    JSON.print(io, Dict("julia" => string(VERSION), "libraries" => sort(libraries)))
end
