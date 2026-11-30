/* C/C++ compile and run only in an opaque-origin browser Worker. */
(()=>{'use strict';
const version='8.0.1-648c4a8',token=()=>[...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('');
const words='int char void float double long short signed unsigned const static struct enum union typedef sizeof return if else for while do switch case break continue include printf scanf puts malloc free strlen memcpy sqrt main class namespace public private protected virtual template typename auto constexpr using new delete nullptr true false std vector string map set array sort cout cin endl'.split(' ');
function basic(kind){return kind==='complete'?{items:words.map(label=>({label,type:'keyword',detail:'C/C++ 基础候选'}))}:kind==='diagnostics'?{unavailable:true,detail:'Clang · 首次运行后启用编译诊断与语义补全'}:kind==='signature'?{signatures:[]}:kind==='definition'?{targets:[]}:{info:[]};}
function create({language='cpp',onProgress=()=>{}}={}){
  let frame=null,port=null,boot=null,cancelBoot=null,current=null,count=0,generation=token(),initialized=false;
  const requests=new Map();
  function reset(detail='C/C++ 执行环境已关闭。'){
    if(current){const job=current;current=null;clearTimeout(job.timer);job.resolve({status:'interrupted',detail,outputs:[],variables:[],count:job.count,generation:job.generation,runtime:'browser'});}
    if(cancelBoot){const cancel=cancelBoot;cancelBoot=null;cancel();}
    for(const job of requests.values()){clearTimeout(job.timer);job.resolve({unavailable:true,detail});}requests.clear();
    port?.postMessage({stop:true});port?.close();frame?.remove();frame=port=boot=null;initialized=false;count=0;generation=token();
  }
  function ready(){
    if(boot)return boot;
    boot=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{reset();reject(new Error('C/C++ 浏览器线程启动超时。'));},15000);
      cancelBoot=()=>{clearTimeout(timer);reject(new Error('C/C++ 线程启动已取消。'));};
      const channel=new MessageChannel();port=channel.port1;const base=new URL('/_assist/assets/clang/'+version+'/',location.href).href;
      port.onmessage=event=>{const data=event.data;
        if(data.ready){port.postMessage({init:true,base});return;}
        if(data.initialized){clearTimeout(timer);cancelBoot=null;initialized=true;resolve();return;}
        if(data.bootError){const message=data.bootError;reset(message);reject(new Error(message));return;}
        if(current&&data.id===current.id){const job=current;
          if(data.phase){const ms=data.phase==='load'?120000:data.phase==='run'?10000:60000;clearTimeout(job.timer);job.timer=setTimeout(()=>reset((data.phase==='run'?'计算超过 10 秒':data.phase==='load'?'资源加载超过 120 秒':'编译超过 60 秒')+'，已停止。'),ms);onProgress(({load:'正在加载 Clang 工具链，首次约 18.2 MiB…',compile:'正在浏览器编译…',link:'正在浏览器链接…',run:'正在运行 WASM…'})[data.phase]);return;}
          current=null;clearTimeout(job.timer);const result=data.result||{status:'error',detail:data.error,outputs:[{type:'error',text:data.error}],variables:[]};job.resolve({...result,count:job.count,generation:job.generation,runtime:'browser'});return;
        }
        const job=requests.get(data.id);if(job&&!data.phase){requests.delete(data.id);clearTimeout(job.timer);job.resolve(data.result||{unavailable:true,detail:data.error});}
      };
      frame=document.createElement('iframe');frame.hidden=true;frame.title='Clang C/C++ 隔离执行环境';frame.setAttribute('sandbox','allow-scripts');frame.referrerPolicy='no-referrer';const host=frame;
      frame.onload=()=>{if(frame!==host)return;host.contentWindow.postMessage({source:'importScripts('+JSON.stringify(new URL('/_assist/assets/clang-worker.js?v=20260917-1',location.href).href)+');'},'*',[channel.port2]);};
      frame.src='/_assist/assets/clang-frame.html';document.body.append(frame);
    });return boot;
  }
  async function run(source,{stdin=''}={}){
    if(current)throw new Error('C/C++ 正在运行。');
    // Establish the job before loading so Stop also cancels a cold start.
    return new Promise(resolve=>{const job={id:token(),count:++count,generation,resolve,timer:null};current=job;
      ready().then(()=>{if(current!==job)return;job.timer=setTimeout(()=>reset('加载超时，已停止。'),120000);port.postMessage({id:job.id,kind:'run',language,source,stdin});}).catch(error=>{if(current!==job)return;current=null;resolve({status:'error',detail:error.message,outputs:[{type:'error',text:error.message}],variables:[],count:job.count,generation:job.generation,runtime:'browser'});});
    });
  }
  function analysis(kind,source,line=1,column=0){
    if(!initialized||!['complete','diagnostics'].includes(kind))return Promise.resolve(basic(kind));
    if(current)return Promise.resolve({unavailable:true,detail:'Clang 正在运行，结束后可继续补全。'});
    return new Promise(resolve=>{const id=token(),timer=setTimeout(()=>{reset('Clang 分析超过 15 秒，已关闭线程。');},15000);requests.set(id,{resolve,timer});port.postMessage({id,kind:'analysis',feature:kind,language,source,line,column});});
  }
  return {run,analysis,reset,stop:()=>reset('已停止 C/C++ 编译或运行。'),state:()=>({state:current?'busy':initialized?'idle':'absent',count,generation})};
}
window.BookClangEngine={version,create,analysis:basic};
})();
