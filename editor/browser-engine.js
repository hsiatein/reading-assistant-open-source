import {parse} from 'acorn';

function declarations(ast){
  const result=[];
  function pattern(node){if(!node)return;if(node.type==='Identifier')result.push({name:node.name,line:node.loc.start.line,column:node.loc.start.column});else if(node.type==='RestElement')pattern(node.argument);else if(node.type==='AssignmentPattern')pattern(node.left);else if(node.type==='ArrayPattern')node.elements.forEach(pattern);else if(node.type==='ObjectPattern')node.properties.forEach(p=>pattern(p.type==='RestElement'?p.argument:p.value));}
  for(const n of ast.body){if(n.type==='VariableDeclaration')n.declarations.forEach(d=>pattern(d.id));else if(n.type==='FunctionDeclaration'||n.type==='ClassDeclaration')pattern(n.id);}
  return result;
}
function syntax(source){return parse(source,{ecmaVersion:'latest',sourceType:'script',locations:true});}

// This function is serialized into an opaque-origin worker. No reader-page objects are passed in.
function workerMain(){
  const send=self.postMessage.bind(self),load=self.importScripts.bind(self),evaluate=(0,eval),makeURL=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL),NativeBlob=Blob;
  let outputs=[],size=0,known=new Set(),waiting=[];
  function format(value){try{if(typeof value==='string')return value.slice(0,64000);if(typeof value==='bigint')return value.toString()+'n';if(typeof value==='function')return '[Function '+value.name+']';if(value===undefined)return 'undefined';const seen=new WeakSet();return JSON.stringify(value,(k,v)=>{if(typeof v==='bigint')return v.toString()+'n';if(v&&typeof v==='object'){if(seen.has(v))return '[Circular]';seen.add(v);}return v;},2)?.slice(0,64000)??String(value);}catch{return '[无法显示的值]';}}
  function output(...values){if(size>=64000||outputs.length>=100)return;const text=values.map(format).join(' ').slice(0,64000-size)+'\n';size+=text.length;outputs.push({type:'stream',text});}
  self.console=Object.freeze({log:output,info:output,warn:output,error:output,debug:output,table:output,assert:(v,...a)=>{if(!v)output('Assertion failed',...a);},clear:()=>{outputs=[];size=0;}});
  self.print=output;self.display=value=>{if(value&&typeof value.then==='function')waiting.push(Promise.resolve(value).then(v=>{if(v!==undefined)output(v);}));else if(value!==undefined)output(value);};
  self.onmessage=async event=>{
    const {id,source,names}=event.data;outputs=[];size=0;waiting=[];let status='finished',detail='';
    const url=makeURL(new NativeBlob([source],{type:'text/javascript'}));
    try{load(url);names.forEach(n=>known.add(n));await Promise.all(waiting);}
    catch(error){status='error';detail=String(error?.stack||error).slice(0,4000);outputs.push({type:'error',text:detail});}
    finally{revoke(url);}
    const variables=[];for(const name of [...known].slice(-100)){try{const value=evaluate(name);variables.push({name,type:typeof value,value:format(value).slice(0,2000)});}catch{}}
    send({id,status,outputs,detail,variables});
  };
}

const token=()=>[...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('');
function create(){
  let frame=null,port=null,boot=null,current=null,cancelBoot=null,count=0,generation=token();
  function reset(detail='浏览器内核已关闭，变量已清空。'){
    if(current){const pending=current;current=null;clearTimeout(pending.timer);pending.resolve({status:'interrupted',detail,outputs:[],variables:[],count:pending.count,generation,runtime:'browser'});}
    if(cancelBoot){const cancel=cancelBoot;cancelBoot=null;cancel();}port?.postMessage({stop:true});port?.close();frame?.remove();frame=port=boot=null;count=0;generation=token();
  }
  function ready(){
    if(boot)return boot;
    boot=new Promise((resolve,reject)=>{
      frame=document.createElement('iframe');frame.hidden=true;frame.setAttribute('sandbox','allow-scripts');frame.title='JavaScript 独立执行环境';frame.referrerPolicy='no-referrer';
      const channel=new MessageChannel();port=channel.port1;
      const timer=setTimeout(()=>{reset();reject(new Error('浏览器执行线程启动超时。'));},5000);
      cancelBoot=()=>{clearTimeout(timer);reject(new Error('浏览器执行线程启动已取消。'));};
      port.onmessage=e=>{const data=e.data;if(data.ready){clearTimeout(timer);cancelBoot=null;resolve();return;}if(data.bootError){clearTimeout(timer);cancelBoot=null;reset();reject(new Error(data.bootError));return;}if(current&&data.id===current.id){const pending=current;current=null;clearTimeout(pending.timer);pending.resolve({...data,count:pending.count,generation,runtime:'browser'});}};
      const host=frame;frame.onload=()=>{if(frame===host)host.contentWindow.postMessage({source:'('+workerMain.toString()+')()'},'*',[channel.port2]);};
      frame.src='/_assist/assets/browser-frame.html';
      document.body.append(frame);
    });return boot;
  }
  async function run(source){
    if(current)throw new Error('此浏览器内核正在运行。');
    let ast,names,code;
    try{ast=syntax(source);names=declarations(ast).map(n=>n.name);const last=ast.body.at(-1);code=last?.type==='ExpressionStatement'?source.slice(0,last.start)+'display(('+source.slice(last.expression.start,last.expression.end)+'));'+source.slice(last.end):source;}
    catch(error){return {status:'error',outputs:[{type:'error',text:String(error)}],detail:String(error),variables:[],count:++count,generation,runtime:'browser'};}
    await ready();
    return new Promise(resolve=>{const id=token();current={id,resolve,count:++count,timer:setTimeout(()=>reset('运行超过 10 秒，已停止并清空浏览器变量。'),10000)};port.postMessage({id,source:code,names});});
  }
  return {run,reset,stop:()=>reset('已停止浏览器运行；该内核的变量已清空。'),state:()=>({state:current?'busy':frame?'idle':'absent',count,generation})};
}

const globals=['console','print','display','Math','JSON','Array','Object','Number','String','Boolean','BigInt','Date','Map','Set','Promise','Uint8Array','Float64Array','parseInt','parseFloat','isNaN','Infinity','NaN'];
const members={Math:['abs','sqrt','pow','sin','cos','tan','log','exp','floor','ceil','round','max','min','random','PI','E'],JSON:['parse','stringify'],Array:['from','isArray','of'],Object:['keys','values','entries','fromEntries','assign'],Number:['isFinite','isInteger','isNaN','EPSILON'],console:['log','info','warn','error','table','assert','clear']};
function analysis(kind,code,line=1,column=0){
  let ast,error;try{ast=syntax(code);}catch(e){error=e;}
  if(kind==='diagnostics')return {diagnostics:error?[{line:error.loc?.line||1,column:error.loc?.column||0,end_line:error.loc?.line||1,end_column:(error.loc?.column||0)+1,severity:'error',message:error.message}]:[]};
  const definitions=ast?declarations(ast):[],lines=code.split('\n'),before=lines.slice(0,line-1).join('\n')+(line>1?'\n':'')+[...(lines[line-1]||'')].slice(0,column).join('');
  if(kind==='complete'){const object=before.match(/([\w$]+)\.[\w$]*$/)?.[1];const names=object?members[object]||[]:[...globals,...definitions.map(d=>d.name),'let','const','var','function','return','for','while','if','else','true','false','null'];return {items:[...new Set(names)].map(label=>({label,type:'variable',detail:'浏览器 JavaScript'}))};}
  const word=(lines[line-1]||'').slice(0,column).match(/[\w$]+$/)?.[0]||'';
  if(kind==='definition')return {targets:definitions.filter(d=>d.name===word)};
  return kind==='signature'?{signatures:[]}:{info:[]};
}
window.BookBrowserEngine={create,analysis};
