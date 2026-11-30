/* Rust compile and run only in an opaque-origin browser Worker. */
(()=>{'use strict';
const version='weblings-test7-d0cd7a9',token=()=>[...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('');
const words='fn let mut pub impl trait struct enum match if else while loop for in return break continue const static async await move use mod self Self super crate where type dyn unsafe extern ref as true false Some None Ok Err Option Result Vec String println print eprintln vec std'.split(' ');
function basic(kind,source=''){return kind==='complete'?{items:[...new Set([...words,...(source.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g)||[])])].slice(0,400).map(label=>({label,type:'variable',detail:'Rust 基础候选；非 rust-analyzer'}))}:kind==='diagnostics'?{unavailable:true,detail:'rustc · 首次运行后启用类型与借用诊断'}:kind==='signature'?{signatures:[]}:kind==='definition'?{targets:[]}:{info:[]};}

function create({language='rustwasm',onProgress=()=>{}}={}){
  let frame=null,port=null,boot=null,cancelBoot=null,current=null,count=0,generation=token(),initialized=false;
  const requests=new Map();
  function reset(detail='Rust 执行环境已关闭。'){
    if(current){const job=current;current=null;clearTimeout(job.timer);job.resolve({status:'interrupted',detail,outputs:[],variables:[],count:job.count,generation:job.generation,runtime:'browser'});}
    if(cancelBoot){const cancel=cancelBoot;cancelBoot=null;cancel();}
    for(const job of requests.values()){clearTimeout(job.timer);job.resolve({unavailable:true,detail});}requests.clear();
    port?.postMessage({stop:true});port?.close();frame?.remove();frame=port=boot=null;initialized=false;count=0;generation=token();
  }
  function ready(){
    if(boot)return boot;
    boot=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{reset();reject(new Error('Rust 浏览器线程启动超时。'));},30000);
      cancelBoot=()=>{clearTimeout(timer);reject(new Error('Rust 线程启动已取消。'));};
      const channel=new MessageChannel();port=channel.port1;const base=new URL('/_assist/assets/rust/'+version+'/',location.href).href;
      port.onmessage=event=>{const data=event.data;
        if(data.ready){port.postMessage({init:true,base});return;}
        if(data.initialized){clearTimeout(timer);cancelBoot=null;initialized=true;resolve();return;}
        if(data.bootError){const message=data.bootError;reset(message);reject(new Error(message));return;}
        if(current&&data.id===current.id){const job=current;
          if(data.phase){const ms=data.phase==='load'?180000:data.phase==='run'?10000:120000;clearTimeout(job.timer);job.timer=setTimeout(()=>reset((data.phase==='run'?'计算超过 10 秒':data.phase==='load'?'资源加载超过 180 秒':'编译超过 120 秒')+'，已停止。'),ms);onProgress(({load:'正在加载 Rust 工具链，首次约 41.3 MiB…',compile:'正在浏览器编译…',link:'正在浏览器链接…',run:'正在运行 WASM…'})[data.phase]);return;}
          current=null;clearTimeout(job.timer);const result=data.result||{status:'error',detail:data.error,outputs:[{type:'error',text:data.error}],variables:[]};job.resolve({...result,count:job.count,generation:job.generation,runtime:'browser'});return;
        }
        const job=requests.get(data.id);if(job&&!data.phase){requests.delete(data.id);clearTimeout(job.timer);job.resolve(data.result||{unavailable:true,detail:data.error});}
      };
      frame=document.createElement('iframe');frame.hidden=true;frame.title='Rust 隔离执行环境';frame.setAttribute('sandbox','allow-scripts');frame.referrerPolicy='no-referrer';const host=frame;
      frame.onload=()=>{if(frame!==host)return;host.contentWindow.postMessage({source:'importScripts('+JSON.stringify(new URL('/_assist/assets/rust-browser-worker.js?v=20260917-1',location.href).href)+');'},'*',[channel.port2]);};
      frame.src='/_assist/assets/rust-browser-frame.html';document.body.append(frame);
    });return boot;
  }
  async function run(source,{stdin=''}={}){
    if(current)throw new Error('Rust 正在运行。');
    // Establish the job before loading so Stop also cancels a cold start.
    return new Promise(resolve=>{const job={id:token(),count:++count,generation,resolve,timer:null};current=job;
      ready().then(()=>{if(current!==job)return;job.timer=setTimeout(()=>reset('加载超时，已停止。'),180000);port.postMessage({id:job.id,kind:'run',language,source,stdin});}).catch(error=>{if(current!==job)return;current=null;resolve({status:'error',detail:error.message,outputs:[{type:'error',text:error.message}],variables:[],count:job.count,generation:job.generation,runtime:'browser'});});
    });
  }
  function analysis(kind,source,line=1,column=0){
    if(!initialized||kind!=='diagnostics')return Promise.resolve(basic(kind,source));
    if(current)return Promise.resolve({unavailable:true,detail:'rustc 正在运行，结束后可继续补全。'});
    return new Promise(resolve=>{const id=token(),timer=setTimeout(()=>{reset('rustc 分析超过 30 秒，已关闭线程。');},30000);requests.set(id,{resolve,timer});port.postMessage({id,kind:'analysis',feature:kind,language,source,line,column});});
  }
  return {run,analysis,reset,stop:()=>reset('已停止 Rust 编译或运行。'),state:()=>({state:current?'busy':initialized?'idle':'absent',count,generation})};
}
window.BookRustBrowserEngine={version,create,analysis:basic};
})();
