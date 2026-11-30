using LanguageServer
# The language service analyzes documents; it never includes or evaluates them.
symbols = joinpath(homedir(), "symbolstore")
cp("/opt/julia-symbols", symbols; force=true)
server = LanguageServer.LanguageServerInstance(stdin, stdout, "/opt/julia-env", ENV["JULIA_DEPOT_PATH"], nothing, symbols, false)
server.runlinter = true
hasproperty(server, :symbolcache_download) && (server.symbolcache_download = false)
hasproperty(server, :max_concurrent_indexing_processes) && (server.max_concurrent_indexing_processes = 1)
run(server)
