"""Notebook-like PNG output; only the runner's validated PNG copies reach the browser."""
module ReaderDisplay
struct Display <: AbstractDisplay
    directory::String
    count::Base.RefValue{Int}
end
Base.displayable(::Display, mime::MIME) = mime isa MIME"image/png" || mime isa MIME"text/plain"
function Base.display(d::Display, ::MIME"image/png", value)
    d.count[] >= 4 && return
    d.count[] += 1
    mkpath(d.directory)
    open(joinpath(d.directory, string(d.count[]) * ".png"), "w") do io
        show(io, MIME"image/png"(), value)
    end
end
function Base.display(d::Display, value)
    if showable(MIME"image/png"(), value)
        display(d, MIME"image/png"(), value)
    else
        show(IOContext(stdout, :limit=>true, :displaysize=>(20, 90)), MIME"text/plain"(), value)
        println()
    end
end
Base.display(::Display, ::MIME"text/plain", value) = (show(IOContext(stdout, :limit=>true), MIME"text/plain"(), value); println())
pushdisplay(Display(joinpath(pwd(), "figures"), Ref(0)))
end
