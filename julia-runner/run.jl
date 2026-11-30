include("/runner/display.jl")
try
    value = include(ARGS[1])
    value === nothing || display(value)
catch err
    Base.display_error(stderr, err, catch_backtrace())
    exit(1)
end
