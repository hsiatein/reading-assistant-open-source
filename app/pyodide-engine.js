/* Python in an opaque-origin Web Worker; only pinned runtime downloads are allowed. */
(()=>{'use strict';
const VERSION='314.0.7',packages=['numpy','scipy','sympy','pandas','matplotlib','networkx','scikit-learn'];
const token=()=>[...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('');
function workerMain(){
  const send=self.postMessage.bind(self);
  let py=null,helper=null,outputs=[],size=0,imageSize=0,imageCount=0,queue=Promise.resolve();
  function text(text,type='stream'){text=String(text).slice(0,64000-size);if(!text||outputs.length>=100)return;size+=text.length;outputs.push({type,text});}
  function picture(png){if(imageCount>=4||outputs.length>=100||png.length>2000000||imageSize+png.length>4000000){text('图像输出达到上限，请减少图像数量或尺寸。\n');return;}imageCount++;imageSize+=png.length;outputs.push({type:'display',data:{'image/png':png}});}
  async function boot(base,progress){
    if(py)return;
    progress('首次启动 Python，正在加载浏览器运行时…');
    importScripts(base+'reader-pyodide.js');
    py=await self.loadReaderPyodide({indexURL:base,stdout:s=>text(s+'\n'),stderr:s=>text(s+'\n'),env:{MPLBACKEND:'Agg',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'}});
    py.setStdout({batched:s=>text(s+'\n')});py.setStderr({batched:s=>text(s+'\n')});
    const scope=py.toPy({_text:text,_picture:picture});
    helper=py.runPython(`
import ast, builtins, io, base64, sys, json, traceback
class ReaderRuntime:
    def __init__(self):
        self.namespace = {'__name__': '__main__', 'display': self.display}
    def display(self, value):
        if value is None: return
        try:
            if 'matplotlib.figure' in sys.modules and isinstance(value, sys.modules['matplotlib.figure'].Figure):
                self.figure(value)
                return
            _text(repr(value)[:64000] + '\\n')
        except Exception as e: _text(str(e)[:2000] + '\\n', 'error')
    def figure(self, fig):
        stream = io.BytesIO()
        fig.savefig(stream, format='png', dpi=100, bbox_inches='tight')
        _picture(base64.b64encode(stream.getvalue()).decode('ascii'))
        sys.modules['matplotlib.pyplot'].close(fig)
    def show(self, *args, **kwargs):
        plt = sys.modules.get('matplotlib.pyplot')
        if plt:
            for number in plt.get_fignums()[:4]: self.figure(plt.figure(number))
            if plt.get_fignums():
                _text('每格最多显示 4 张图像。\\n')
                plt.close('all')
    def plots(self):
        import matplotlib
        matplotlib.use('Agg')
        import matplotlib.pyplot as plt
        plt.switch_backend('Agg')
        plt.show = lambda *args, **kwargs: self.show(*args, **kwargs)
    def variables(self):
        result = []
        for name, value in list(self.namespace.items()):
            if name.startswith('_') or name == 'display': continue
            try: result.append({'name':name, 'type':type(value).__name__, 'value':repr(value)[:2000]})
            except Exception: pass
        return json.dumps(result[-100:], ensure_ascii=False)
    def analyze(self, kind, source, line, column):
        if kind == 'diagnostics':
            try: ast.parse(source); return json.dumps({'diagnostics':[]})
            except SyntaxError as e:
                return json.dumps({'diagnostics':[{'line':e.lineno or 1,'column':max(0,(e.offset or 1)-1),'end_line':e.end_lineno or e.lineno or 1,'end_column':max(1,(e.end_offset or e.offset or 1)-1),'severity':'error','message':e.msg}]})
        import jedi
        script = jedi.Script(source)
        if kind == 'complete':
            items = [{'label':c.name,'type':c.type,'detail':c.description} for c in script.complete(line, column)[:150]]
            prefix = source.splitlines()[line-1][:column] if source.splitlines() else ''
            if '.' not in (prefix.split()[-1] if prefix.split() else ''):
                items.extend({'label':name,'type':'variable','detail':'当前浏览器内核'} for name in self.namespace if not name.startswith('_'))
            return json.dumps({'items':items})
        if kind == 'signature':
            return json.dumps({'signatures':[{'label':s.to_string(),'active':s.index,'parameters':[p.name for p in s.params]} for s in script.get_signatures(line,column)]})
        if kind == 'definition':
            return json.dumps({'targets':[{'name':d.name,'line':d.line,'column':d.column} for d in script.goto(line,column) if d.module_path is None and d.line]})
        return json.dumps({'info':[{'label':d.description,'doc':d.docstring()[:3000]} for d in script.infer(line,column)[:3]]})
ReaderRuntime()
`,{globals:scope});scope.destroy();
  }
  self.onmessage=event=>{queue=queue.then(async()=>{
    const data=event.data,{id}=data;
    const progress=detail=>send({id,progress:detail});
    if(data.kind==='analysis'){
      try{if(data.analysis!=='diagnostics')await py.loadPackage('jedi');send({id,analysis:JSON.parse(helper.analyze(data.analysis,data.source,data.line,data.column))});}
      catch{send({id,analysis:{}});}return;
    }
    outputs=[];size=0;imageSize=0;imageCount=0;let status='finished',detail='',variables=[];
    try{
      await boot(data.base,progress);
      progress('正在检查并按需加载代码依赖…');
      await py.loadPackagesFromImports(data.source,{messageCallback:progress,errorCallback:progress});
      if(py.loadedPackages.matplotlib)helper.plots();
      send({id,executing:true});
      const value=await py.runPythonAsync(data.source,{globals:helper.namespace,filename:'<exercise>'});
      try{helper.display(value);}finally{if(value&&typeof value.destroy==='function')value.destroy();}
    }catch(error){status='error';detail=String(error?.message||error).slice(-4000);text(detail,'error');}
    finally{if(helper){try{helper.show();variables=JSON.parse(helper.variables());}catch(error){text(String(error),'error');}}}
    send({id,status,detail,outputs,variables});
  }).catch(error=>send({id:event.data.id,status:'error',detail:String(error),outputs:[],variables:[]}));};
}

function create(options={}){
  let frame=null,port=null,boot=null,cancelBoot=null,current=null,count=0,generation=token(),analyzing=null;
  function reset(detail='浏览器 Python 内核已关闭，变量已清空。'){
    if(current){const pending=current;current=null;clearTimeout(pending.timer);pending.resolve({status:'interrupted',detail,outputs:[],variables:[],count:pending.count,generation,runtime:'browser'});}
    if(analyzing){clearTimeout(analyzing.timer);analyzing.resolve({});analyzing=null;}
    cancelBoot?.();cancelBoot=null;port?.postMessage({stop:true});port?.close();frame?.remove();frame=port=boot=null;count=0;generation=token();
  }
  function ready(){
    if(boot)return boot;
    boot=new Promise((resolve,reject)=>{
      frame=document.createElement('iframe');frame.hidden=true;frame.setAttribute('sandbox','allow-scripts');frame.title='Python 浏览器独立执行环境';frame.referrerPolicy='no-referrer';
      const channel=new MessageChannel();port=channel.port1;
      cancelBoot=()=>reject(new Error('浏览器 Python 启动已取消。'));
      port.onmessage=e=>{const data=e.data;
        if(data.ready){cancelBoot=null;resolve();return;}
        if(data.bootError){reset(data.bootError);return;}
        if(analyzing&&data.id===analyzing.id&&data.analysis){clearTimeout(analyzing.timer);analyzing.resolve(data.analysis);analyzing=null;return;}
        if(!current||data.id!==current.id)return;
        if(data.progress){options.onProgress?.(data.progress);return;}
        if(data.executing){clearTimeout(current.timer);current.timer=setTimeout(()=>reset('计算超过 60 秒，已停止并清空浏览器 Python 变量。'),60000);options.onProgress?.('Python 正在浏览器计算…');return;}
        const pending=current;current=null;clearTimeout(pending.timer);pending.resolve({...data,count:pending.count,generation,runtime:'browser'});
      };
      const host=frame;frame.onload=()=>{if(frame===host)host.contentWindow.postMessage({source:'('+workerMain.toString()+')()'},'*',[channel.port2]);};
      frame.src='/_assist/assets/pyodide-frame.html';document.body.append(frame);
    });return boot;
  }
  function run(source){
    if(current)throw new Error('此浏览器 Python 内核正在运行。');
    return new Promise(resolve=>{
      const id=token();current={id,resolve,count:++count,timer:setTimeout(()=>reset('Python 或依赖加载超过 120 秒，请检查连接后重试。'),120000)};
      ready().then(()=>{if(current?.id===id)port.postMessage({id,source,base:location.origin+'/_assist/assets/pyodide/'+VERSION+'/'});}).catch(error=>{if(current?.id===id)reset(error.message);});
    });
  }
  async function analyze(kind,source,line=1,column=0){
    if(!frame||current||analyzing)return analysis(kind,source,line,column);
    return new Promise(resolve=>{const id=token();analyzing={id,resolve,timer:setTimeout(()=>{if(analyzing?.id===id){analyzing=null;resolve({});}},10000)};port.postMessage({id,kind:'analysis',analysis:kind,source,line,column});}).then(data=>{const field={complete:'items',diagnostics:'diagnostics',signature:'signatures',definition:'targets',hover:'info'}[kind];return Array.isArray(data[field])?data:analysis(kind,source);});
  }
  return {run,analysis:analyze,reset,stop:()=>reset('已停止浏览器 Python；该内核的变量已清空。'),state:()=>({state:current?'busy':frame?'idle':'absent',count,generation})};
}
const words=['print','display','range','len','sum','min','max','abs','round','sorted','enumerate','zip','list','dict','set','tuple','int','float','str','bool','import','from','def','class','for','while','if','else','return','True','False','None','numpy','scipy','sympy','pandas','matplotlib','networkx','sklearn'];
function analysis(kind,source){return kind==='complete'?{items:[...new Set([...words,...(source.match(/\b[A-Za-z_]\w*\b/g)||[])])].map(label=>({label,type:'variable',detail:'浏览器 Python · 运行后启用 Jedi'}))}:kind==='diagnostics'?{unavailable:true,detail:'浏览器 Python · 运行前基础补全；运行后提供语法检查与 Jedi 提示。'}:kind==='signature'?{signatures:[]}:{info:[]};}
window.BookPyodideEngine={create,analysis,packages,version:VERSION};
})();
