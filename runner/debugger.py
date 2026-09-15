"""Runs only inside the networkless worker, after dropping to a per-session UID.

bdb controls execution; isolation is provided by Linux/Docker, not Python tracing.
The protocol uses inherited descriptors, separate from the program's stdin/output.
"""
import bdb
import builtins
import json
import os
import sys
import traceback
import types


def preview(value, depth=0):
    """Bounded previews without invoking arbitrary user __repr__ methods."""
    t = type(value)
    if t in (str, bytes):
        return repr(value[:300]) + (' …' if len(value) > 300 else '')
    if t in (int, float, bool, complex, type(None)):
        try:
            return repr(value)[:500]
        except ValueError:
            return '<large integer>'
    if depth >= 3:
        return '<' + t.__name__ + ' …>'
    if t in (list, tuple, dict, set, frozenset):
        if t is dict:
            items = list(__import__('itertools').islice(value.items(), 12))
            text = ', '.join(preview(k, depth+1)+': '+preview(v, depth+1) for k,v in items)
            return ('{'+text+(', …' if len(value)>12 else '')+'}')[:1200]
        items = list(__import__('itertools').islice(value, 12))
        left, right = ('[', ']') if t is list else ('(', ')') if t is tuple else ('{', '}')
        return (left+', '.join(preview(v, depth+1) for v in items)+(', …' if len(value)>12 else '')+right)[:1200]
    np = sys.modules.get('numpy')
    if np is not None and t in (np.bool_,np.int8,np.int16,np.int32,np.int64,
                                np.uint8,np.uint16,np.uint32,np.uint64,
                                np.float16,np.float32,np.float64,np.complex64,np.complex128,np.str_,np.bytes_):
        return preview(value.item(),depth)
    if np is not None and t is np.ndarray and not value.dtype.hasobject:
        return ('shape='+str(value.shape)+' dtype='+str(value.dtype)+' '+np.array2string(value, threshold=16, edgeitems=2, max_line_width=75))[:1200]
    pd = sys.modules.get('pandas')
    if pd is not None and t in (pd.DataFrame,pd.Series):
        # Render a bounded sample cell by cell; pandas.to_string/repr may invoke user objects.
        if t is pd.DataFrame:
            nr,nc=value.shape
            columns=[preview(value.columns[i],depth+1) for i in range(min(nc,6))]
            lines=['DataFrame shape='+str(value.shape),'index | '+' | '.join(columns)+(' | …' if nc>6 else '')]
            for row in range(min(nr,5)):
                lines.append(preview(value.index[row],depth+1)+' | '+' | '.join(preview(value.iat[row,col],depth+1) for col in range(min(nc,6))))
        else:
            nr=len(value)
            lines=['Series length='+str(nr)+' name='+preview(value.name,depth+1)]
            for row in range(min(nr,5)):
                lines.append(preview(value.index[row],depth+1)+' | '+preview(value.iat[row],depth+1))
        if nr>5:lines.append('…')
        return '\n'.join(lines)[:1200]
    if t is types.ModuleType:
        return '<module '+value.__name__+'>'
    if t is types.FunctionType:
        return '<function '+value.__name__+'>'
    return '<'+t.__module__+'.'+t.__name__+'>'


def variables(mapping):
    rows = []
    for key in sorted(k for k in mapping if isinstance(k,str) and not k.startswith('__'))[:100]:
        value = mapping[key]
        try:
            rows.append({'name': key[:120], 'type': type(value).__name__[:120], 'value': preview(value)[:1200]})
        except BaseException:
            rows.append({'name': key, 'type': 'object', 'value': '<preview unavailable>'})
    return rows


class Debugger(bdb.Bdb):
    def __init__(self, filename, incoming, outgoing, config):
        super().__init__()
        self.filename = self.canonic(filename)
        self.incoming, self.outgoing = incoming, outgoing
        self.initial = True
        self.mode = config['mode']
        self.breakpoints = []
        self.update_breaks(config.get('breakpoints', []))

    def emit(self, event, **data):
        self.outgoing.write(json.dumps({'event': event, **data}, ensure_ascii=True)+'\n')
        self.outgoing.flush()

    def update_breaks(self, lines):
        self.clear_all_breaks()
        self.breakpoints = []
        for line in sorted(set(lines)):
            if self.set_break(self.filename, line) is None:
                self.breakpoints.append(line)

    def trace_dispatch(self, frame, event, arg):
        # Step only through reader code, never the debugger or installed libraries.
        if self.canonic(frame.f_code.co_filename) != self.filename:
            return None
        return super().trace_dispatch(frame, event, arg)

    def user_line(self, frame):
        if self.initial:
            self.initial = False
            if self.mode == 'run' and frame.f_lineno not in self.breakpoints:
                self.set_continue()
                return
        self.pause(frame, 'breakpoint' if frame.f_lineno in self.breakpoints else 'step')

    def user_return(self, frame, value):
        # Returning from a user function is a distinct debugger stop.
        if frame.f_code.co_name != '<module>':
            self.pause(frame, 'return', returned=preview(value))

    def user_exception(self, frame, info):
        # Unhandled exceptions are reported with the last useful stack in main().
        pass

    def frames(self, frame):
        result = []
        while frame is not None:
            if self.canonic(frame.f_code.co_filename) == self.filename:
                result.append(frame)
            frame = frame.f_back
        return result[:40]

    def snapshot(self, frames, selected=0, **extra):
        frame = frames[selected]
        self.emit('paused', line=frames[0].f_lineno, selected_frame=selected,
                  stack=[{'name': f.f_code.co_name, 'line': f.f_lineno} for f in frames],
                  locals=variables(frame.f_locals), globals=variables(frame.f_globals), **extra)

    def pause(self, frame, reason, **extra):
        frames = self.frames(frame)
        self.snapshot(frames, reason=reason, **extra)
        while True:
            line = self.incoming.readline()
            if not line:
                self.set_quit()
                return
            data = json.loads(line)
            action = data.get('action')
            if 'breakpoints' in data:
                self.update_breaks(data['breakpoints'])
            if action == 'frame':
                index = min(max(0, data.get('frame', 0)), len(frames)-1)
                self.snapshot(frames, index, reason=reason, **extra)
                continue
            if action == 'breakpoints':
                self.snapshot(frames, reason=reason, **extra)
                continue
            if action == 'continue': self.set_continue()
            elif action == 'next': self.set_next(frame)
            elif action == 'step': self.set_step()
            elif action == 'out': self.set_return(frame)
            elif action == 'stop': self.set_quit()
            else: continue
            self.emit('running')
            return


def main():
    filename = os.path.abspath(sys.argv[1])
    incoming = os.fdopen(int(sys.argv[2]), 'r', encoding='utf-8')
    outgoing = os.fdopen(int(sys.argv[3]), 'w', encoding='utf-8')
    config = json.loads(incoming.readline())
    debugger = Debugger(filename, incoming, outgoing, config)
    scope = {'__name__':'__main__', '__file__':filename, '__builtins__':builtins.__dict__}
    # Code reads only the explicit input panel, not the debugger command pipe.
    import io
    sys.stdin = io.StringIO(config.get('stdin',''))
    try:
        code = compile(open(filename, encoding='utf-8').read(), filename, 'exec')
        debugger.run(code, scope, scope)
        debugger.emit('finished', locals=variables(scope), globals=variables(scope), line=None, stack=[])
    except BaseException as error:
        tb = error.__traceback__
        frames = []
        while tb:
            if tb.tb_frame.f_code.co_filename == filename: frames.append(tb.tb_frame)
            tb = tb.tb_next
        frames.reverse()
        debugger.emit('error', detail=''.join(traceback.format_exception(type(error), error, error.__traceback__))[-8000:],
                      line=frames[0].f_lineno if frames else getattr(error, 'lineno', None),
                      stack=[{'name':f.f_code.co_name,'line':f.f_lineno} for f in frames],
                      locals=variables(frames[0].f_locals if frames else scope), globals=variables(scope))


if __name__ == '__main__': main()
