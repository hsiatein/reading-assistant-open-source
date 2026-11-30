/* Lazy TypeScript compiler; only emitted JavaScript enters the opaque runtime. */
(()=>{'use strict';
const version='6.0.3';let compiler=null,sequence=0;const pending=new Map();
function closeCompiler(detail){compiler?.terminate();compiler=null;for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error(detail));}pending.clear();}
function request(data){
  if(!compiler){compiler=new Worker('/_assist/assets/typescript/'+version+'/typescript-worker.js?v=20260917-1');compiler.onerror=()=>closeCompiler('TypeScript 编译器加载失败，请重试。');}
  compiler.onmessage=e=>{const p=pending.get(e.data.id);if(!p)return;pending.delete(e.data.id);clearTimeout(p.timer);e.data.error?p.reject(new Error(e.data.error)):p.resolve(e.data.result);};
  return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>closeCompiler('TypeScript 分析超过 30 秒，请精简代码后重试。'),30000);pending.set(id,{resolve,reject,timer});compiler.postMessage({id,...data});});
}
const token=()=>[...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('');
function create(){
  const runtime=window.BookBrowserEngine.create(),history=new Map();let generation=token(),count=0,current=null;
  function reset(detail='TypeScript 内核已关闭，变量与类型上下文已清空。'){
    if(current){const job=current;current=null;job.resolve({status:'interrupted',detail,outputs:[],variables:[],count:job.count,generation:job.generation,runtime:'browser'});}
    runtime.reset();history.clear();count=0;generation=token();
  }
  function context(id){return [...history].filter(([key])=>key!==id).map(([,source])=>source);}
  function analysis(kind,code,line,column,{cellId='lab'}={}){return request({kind,code,line,column,context:context(cellId)});}
  function run(code,{cellId='lab'}={}){
    if(current)return Promise.reject(new Error('此 TypeScript 内核正在运行。'));
    return new Promise(resolve=>{const job={resolve,count:++count,generation};current=job;
      (async()=>{try{
        const compiled=await request({kind:'compile',code,context:context(cellId)});if(current!==job)return;
        let result;
        if(compiled.diagnostics.length){const detail=compiled.diagnostics.map(d=>`第 ${d.line} 行，第 ${d.column+1} 列 · ${d.message}`).join('\n').slice(0,4000);result={status:'error',detail,outputs:[{type:'error',text:detail}],variables:[]};}
        else{result=await runtime.run(compiled.source);if(current!==job)return;if(result.status==='finished')history.set(cellId,code);if(result.status==='interrupted'){history.clear();count=0;generation=token();}}
        current=null;resolve({...result,count:job.count,generation:job.generation,runtime:'browser'});
      }catch(error){if(current!==job)return;current=null;const detail=String(error.message||error).slice(0,4000);resolve({status:'error',detail,outputs:[{type:'error',text:detail}],variables:[],count:job.count,generation:job.generation,runtime:'browser'});}})();
    });
  }
  return {run,analysis,reset,stop:()=>reset('已停止 TypeScript 运行，变量与类型上下文已清空。'),state:()=>({state:current?'busy':count?'idle':'absent',count,generation})};
}
window.BookTypeScriptEngine={version,create,analysis:(kind,code,line,column)=>request({kind,code,line,column})};
window.addEventListener('pagehide',()=>closeCompiler('页面已关闭。'));
})();
