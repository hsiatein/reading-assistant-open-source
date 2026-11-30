"""Compatibility and source-line breakpoint behavior for the pinned Rust/LLDB pair."""
import json
from pathlib import Path
import lldb

_debugger = None


def __lldb_init_module(debugger, _dict):
    global _debugger
    _debugger = debugger
    if not hasattr(lldb.SBValue, 'GetValueAsAddress'):
        lldb.SBValue.GetValueAsAddress = lldb.SBValue.GetValueAsUnsigned
    root = json.loads(Path('/runner/environment.json').read_text())['sysroot']
    debugger.HandleCommand('command script import ' + root + '/lib/rustlib/etc/lldb_lookup.py')


def single_locations(ids):
    # Rust macros can map several instructions in one function to the same source
    # line. Keep its first location; loop iterations still revisit that address.
    target = _debugger.GetSelectedTarget()
    for key in ids:
        breakpoint = target.FindBreakpointByID(int(key))
        groups = {}
        for i in range(breakpoint.GetNumLocations()):
            location = breakpoint.GetLocationAtIndex(i)
            address = location.GetAddress()
            function = address.GetFunction().GetName() or address.GetSymbol().GetName() or ''
            groups.setdefault(function, []).append(location)
        for locations in groups.values():
            locations.sort(key=lambda location: location.GetAddress().GetLoadAddress(target))
            for i, location in enumerate(locations):
                location.SetEnabled(i == 0)
