import DebugAdapter
using Sockets
# DebugAdapter 3.2.1 constructs successive top-level frames from an older task world.
# JuliaInterpreter 0.11.4 now defaults frames to that task world, so functions just defined
# in the script become invisible on step-in. Invoke only that frame factory in the latest
# world, retaining the upstream implementation and ordinary function-call semantics.
if pkgversion(DebugAdapter) == v"3.2.1" && pkgversion(DebugAdapter.JuliaInterpreter) == v"0.11.4"
    function DebugAdapter.DebugEngines.get_next_top_level_frame(state::DebugAdapter.DebugEngines.DebugEngine)
        Base.invokelatest(invoke, DebugAdapter.DebugEngines.get_next_top_level_frame, Tuple{Any}, state)
    end
end
include("/runner/display.jl")
connection = connect(ARGS[1])
Base.invokelatest(run, DebugAdapter.DebugSession(connection))
close(connection)
