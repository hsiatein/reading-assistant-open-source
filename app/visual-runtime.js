/* Runs inside the opaque visual frame, before any author code. */
(()=>{'use strict';
const config=window.__bookVisualConfig||{},errors=[],warnings=[...(config.warnings||[])];
let ready=false,loaded=false;
const send=(kind,detail={})=>parent.postMessage({channel:'book-visual-runtime',token:config.token,kind,...detail},config.origin||'*');
const describe=value=>{try{return String(value?.message||value).slice(0,1200);}catch{return '无法读取错误信息';}};
function fail(value){const message=describe(value);if(errors.length>=20||errors.includes(message))return;errors.push(message);send('error',{message});}
Object.defineProperty(window,'BookVisual',{value:Object.freeze({
 ready(){if(ready||errors.length)return;ready=true;send('ready',{warnings});},
 fail,
 get status(){return {ready,loaded,errors:[...errors],warnings:[...warnings]};}
}),configurable:false,writable:false});
addEventListener('error',event=>{
 if(event.target!==window){const node=event.target;fail('资源加载失败：'+(node?.getAttribute?.('src')||node?.getAttribute?.('href')||node?.tagName||'未知资源'));}
 else fail(event.message||'脚本运行错误');
},true);
addEventListener('unhandledrejection',event=>fail('未处理的异步错误：'+describe(event.reason)));
addEventListener('securitypolicyviolation',event=>fail('安全策略拦截 '+event.effectiveDirective+'：'+(event.blockedURI||'内联代码')));
const original=console.error.bind(console);
console.error=(...args)=>{fail('console.error：'+args.map(describe).join(' '));original(...args);};
addEventListener('load',()=>{loaded=true;send('loaded',{warnings});});
})();
