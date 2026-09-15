"""Static Jedi analysis only. Never use Interpreter, exec, eval, or import user code."""
import ast
import json
import os
import sys
import jedi

jedi.settings.cache_directory = os.path.join(os.environ.get('HOME','/tmp'),'jedi-cache')
# Each request has its own process; Jedi's parser cache is never shared by threads.
# Only installed, trusted library paths. No execution workspace on sys.path.
PROJECT = jedi.Project('/runner', sys_path=[p for p in sys.path if p.startswith('/usr/local/lib/')], smart_sys_path=False)


def analyze(data):
    code=data['code'];line=data.get('line',1);column=data.get('column',0);kind=data['kind']
    lines=code.split('\n')
    if not 1<=line<=len(lines) or not 0<=column<=len(lines[line-1]):raise ValueError('cursor outside document')
    script=jedi.Script(code,path='/runner/reader-main.py',project=PROJECT)
    if kind=='complete':
        items=[]
        for item in script.complete(line,column)[:150]:
            items.append({'label':item.name[:200],'type':item.type,'detail':item.description[:250],
                          'prefix':item.get_completion_prefix_length()})
        return {'items':items}
    if kind=='signature':
        signatures=[]
        for sig in script.get_signatures(line,column)[:3]:
            signatures.append({'label':sig.to_string()[:1200], 'active':sig.index,
                               'parameters':[p.to_string()[:300] for p in sig.params[:30]],
                               'doc':sig.docstring(raw=True)[:1600]})
        return {'signatures':signatures}
    if kind=='hover':
        info=[]
        for item in script.infer(line,column)[:3]:
            info.append({'label':item.description[:300], 'doc':item.docstring()[:3500], 'type':item.type})
        return {'info':info}
    if kind=='definition':
        targets=[]
        for item in script.goto(line,column)[:10]:
            if str(item.module_path)=='/runner/reader-main.py' and item.line:
                targets.append({'line':item.line,'column':item.column,'name':item.name[:200]})
        return {'targets':targets}
    diagnostics=[]
    # The CPython grammar matches the execution engine exactly, including 3.12 syntax.
    try:ast.parse(code,filename='main.py')
    except SyntaxError as e:
        diagnostics.append({'line':e.lineno or 1,'column':max(0,(e.offset or 1)-1),
                            'end_line':e.end_lineno or e.lineno or 1,'end_column':max(0,(e.end_offset or e.offset or 1)-1),
                            'message':e.msg,'severity':'error'})
    return {'diagnostics':diagnostics}


if __name__=='__main__':
    try: print(json.dumps(analyze(json.load(sys.stdin)),ensure_ascii=False))
    except Exception: print(json.dumps({'unavailable':True}))
