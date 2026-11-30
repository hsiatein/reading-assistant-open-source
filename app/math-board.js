/* Shared JSXGraph editor. Untrusted drawing code only runs after an explicit click. */
(()=>{'use strict';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const button=(text,fn)=>{const n=el('button','',text);n.type='button';n.onclick=fn;return n;};
const encode=graph=>JSON.stringify(graph);
function parse(text){if(!text?.trim())return {version:1,code:'',state:{}};let g;try{g=JSON.parse(text);}catch{return {version:1,code:text,state:{}};}if(!g||g.version!==1||typeof g.code!=='string')throw Error('画板 JSON 必须包含 version: 1 和 code。');return {version:1,code:g.code,state:cleanState(g.state||{})};}
function cleanState(s){
 if(!s||typeof s!=='object'||Array.isArray(s))throw Error('无效画板状态');
 const n=x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=1e12,out={};
 if(s.bbox!==undefined){if(!Array.isArray(s.bbox)||s.bbox.length!==4||!s.bbox.every(n)||s.bbox[0]>=s.bbox[2]||s.bbox[1]<=s.bbox[3])throw Error('无效视野');out.bbox=[...s.bbox];}
 for(const name of ['points','sliders']){if(s[name]===undefined)continue;if(!s[name]||typeof s[name]!=='object'||Array.isArray(s[name])||Object.keys(s[name]).length>128)throw Error('画板状态超过上限');out[name]=Object.create(null);for(const [key,v] of Object.entries(s[name])){if(!key||key.length>128||['__proto__','constructor','prototype'].includes(key))throw Error('无效对象 ID');if(name==='points'?(!Array.isArray(v)||v.length!==2||!v.every(n)):!n(v))throw Error('无效坐标');out[name][key]=name==='points'?[...v]:v;}}
 return out;
}
const samples={
 '函数与滑块':"const a = board.create('slider', [[-4,4],[2,4],[-3,1,3]], {id:'parameter-a',name:'a',snapWidth:0.1});\nboard.create('functiongraph', [x => a.Value()*Math.sin(x)], {strokeColor:'#247e83',strokeWidth:3});",
 '几何构造':"const A = board.create('point', [-2,-1], {id:'point-A',name:'A'});\nconst B = board.create('point', [2,-1], {id:'point-B',name:'B'});\nconst C = board.create('point', [0,2], {id:'point-C',name:'C'});\nboard.create('polygon', [A,B,C], {fillColor:'#69b4ba',fillOpacity:0.18});\nboard.create('circumcircle', [A,B,C], {strokeColor:'#ae744a'});",
 '贝塞尔曲线':"const points = [[-3,-2],[-2,3],[2,3],[3,-2]].map((p,i) => board.create('point', p, {id:'control-'+i,name:'P'+i}));\nboard.create('polygonalchain', points, {strokeColor:'#b4bbc4',dash:2});\nboard.create('curve', JXG.Math.Numerics.bezier(points), {strokeColor:'#247e83',strokeWidth:3});"
};
const sessions=new Set();
function create({host,value='',onChange=()=>{},onSave=null,draftKey=null,editable=true,onRuntime=null}){
 const root=el('section','ba-math-board'),toolbar=el('div','ba-math-toolbar'),stage=el('div','ba-math-stage'),status=el('p','ba-math-status');status.setAttribute('role','status');
 let graph,rawError=null,base=value,frame=null,token='',generation=0,request=null,destroyed=false,flushing=[],started=false,readyTimer=null;
 let runSource='',runtimeFailed=false,reporting=Promise.resolve();
 function diagnostic(state,detail=''){
  if(state==='ready'&&runtimeFailed)return;if(state!=='ready'){if(runtimeFailed)return;runtimeFailed=true;}
  if(!onRuntime)return;const data={session:token,state,detail,source:runSource};
  reporting=reporting.then(()=>onRuntime(data)).catch(e=>{if(root.isConnected)status.textContent+='；运行记录未保存：'+e.message;});
 }
 try{graph=parse(value);}catch(e){rawError=e;graph={version:1,code:value,state:{}};}
 const sourceDetails=el('details','ba-math-source'),source=el('textarea');source.setAttribute('aria-label','JSXGraph JavaScript 源码');source.rows=9;source.maxLength=48000;source.spellcheck=false;source.value=graph.code;
 const note=()=>stage.replaceChildren(el('p','ba-math-idle','数学画板 · 点击“运行画板”开始，可拖动点和滑块。Shift + 滚轮缩放，Shift + 拖动平移。'));
 function current(){return encode(graph);}
 function persist(){if(!draftKey)return;try{localStorage.setItem(draftKey,JSON.stringify({base,value:current()}));}catch{status.textContent='本机草稿空间不足，请保存画板。';}}
 function changed(){const text=current();if(text.length>60000){status.textContent='画板超过 60000 字符，请缩短源码。';return false;}onChange(text);persist();return true;}
 function stopped(message='画板已停止，位置与参数保留。'){
  generation++;request?.abort();request=null;clearTimeout(readyTimer);frame?.remove();frame=null;started=false;for(const done of flushing)done();flushing=[];if(!destroyed){note();status.textContent=message;}
 }
 async function run(){
  stopped('正在打开画板…');const at=generation;token=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');request=new AbortController();
  runSource=current();runtimeFailed=false;
  try{
   const r=await fetch('/_assist/math-board/preview',{method:'POST',headers:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:JSON.stringify({text:current(),token}),signal:request.signal});const data=await r.json();
   if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'无法打开数学画板');if(destroyed||at!==generation)return false;
   frame=el('iframe');frame.title='JSXGraph 数学画板';frame.setAttribute('sandbox','allow-scripts');frame.setAttribute('referrerpolicy','no-referrer');frame.srcdoc=data.html;stage.replaceChildren(frame);started=true;
   readyTimer=setTimeout(()=>{if(frame&&at===generation){status.textContent='画板仍未就绪，可检查源码或点击停止。';diagnostic('timeout',status.textContent);}},12000);return true;
  }catch(e){if(at===generation&&e.name!=='AbortError'){status.textContent=e.message;diagnostic('load_error',e.message);}return false;}
 }
 function receive(e){
  const d=e.data;if(!frame||!root.isConnected||e.source!==frame.contentWindow||e.origin!=='null'||!['book-math-board','book-visual-runtime'].includes(d?.channel)||d.token!==token)return;
  if(d.kind==='state'){try{const state=cleanState(d.state);if(JSON.stringify(state)!==JSON.stringify(graph.state)){const old=graph.state;graph.state=state;if(!changed())graph.state=old;else status.textContent=onSave?'位置与参数已更改，点击“保存画板”。':'位置与参数已更新。';}}catch{status.textContent='忽略了无效画板状态。';}}
  else if(d.kind==='ready'&&!runtimeFailed){clearTimeout(readyTimer);status.textContent='画板首帧已就绪 · 全部交互尚未测试';diagnostic('ready');}
  else if(d.kind==='error'){clearTimeout(readyTimer);status.textContent='绘图错误：'+String(d.message||'未知错误').slice(0,600);diagnostic('error',String(d.message||'未知错误').slice(0,1600));}
  else if(d.kind==='flushed'){for(const done of flushing)done();flushing=[];}
 }
 async function flush(){if(!frame)return;await new Promise(resolve=>{const timer=setTimeout(resolve,400);flushing.push(()=>{clearTimeout(timer);resolve();});frame.contentWindow.postMessage({channel:'book-math-board',token,kind:'flush'},'*');});}
 const controls=[button('运行画板',run),button('停止',async()=>{await flush();stopped();}),button('重置位置',()=>{graph.state={};changed();void run();}),button('全屏',async()=>{try{await stage.requestFullscreen();}catch{status.textContent='当前浏览器无法进入全屏。';}})];toolbar.append(...controls);
 if(onSave){const save=button('保存画板',async()=>{save.disabled=true;try{await flush();const text=current();await onSave(text);base=text;try{localStorage.removeItem(draftKey);}catch{}status.textContent='画板已保存，位置与参数一起保留。';}catch(e){status.textContent=e.message+'；本机草稿仍保留。';}finally{save.disabled=false;}});toolbar.append(save);}
 const quick=el('div','ba-math-quick'),formula=el('input');formula.type='text';formula.placeholder='例如 Math.sin(x) 或 x*x';formula.setAttribute('aria-label','函数 f(x) 的 JavaScript 表达式');formula.maxLength=2000;
 function replace(code){if(graph.code.trim()&&!confirm('替换当前画板源码？已保存的版本仍可恢复。'))return;stopped();graph={version:1,code,state:{}};source.value=code;changed();void run();}
 const addFunction=button('添加函数',()=>{if(!formula.value.trim())return;stopped();graph.code+='\nboard.create("functiongraph", [x => ('+formula.value+')], {strokeWidth:3});';source.value=graph.code;changed();void run();});
 quick.append(el('label','','f(x) ='),formula,addFunction);formula.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();e.stopPropagation();addFunction.click();}});
 const examples=el('div','ba-math-examples');examples.append(el('small','','插入示例：'));for(const [name,code] of Object.entries(samples))examples.append(button(name,()=>replace(code)));
 source.oninput=()=>{graph.code=source.value;graph.state={};changed();status.textContent='源码已更改，点击运行画板更新图形。';stopped(status.textContent);};
 source.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();e.stopPropagation();void run();}});
 sourceDetails.append(el('summary','','绘图源码 · JSXGraph'),source,el('small','','已提供 board 和 JXG；使用 board.create(...) 绘图。为点和滑块设置固定 id，可保存并恢复其位置。Ctrl+Enter 运行。'));
 root.append(toolbar,quick,examples,stage,status,sourceDetails);host.append(root);note();quick.hidden=examples.hidden=sourceDetails.hidden=!editable;
 if(rawError){sourceDetails.open=true;status.textContent=rawError.message+' 原始内容已保留在源码中。';}
 if(draftKey){try{const draft=JSON.parse(localStorage.getItem(draftKey)||'null');if(draft&&draft.value!==value){if(draft.base===value){graph=parse(draft.value);source.value=graph.code;onChange(current());status.textContent='已恢复本机未保存的画板，请保存。';}else{const restore=button('恢复本机画板草稿',()=>{if(!confirm('服务器画板已有更新，确定用本机草稿继续编辑？'))return;graph=parse(draft.value);source.value=graph.code;changed();restore.remove();stopped('本机草稿已载入，点击运行查看后再保存。');});toolbar.append(restore);status.textContent='有基于旧版本的本机草稿，未自动覆盖当前画板。';}}}catch{}}
 const session={root,getValue:current,run,flush,stop:stopped,focus:()=>{sourceDetails.open=true;source.focus();},destroy:()=>{if(destroyed)return;destroyed=true;stopped();window.removeEventListener('message',receive);sessions.delete(session);root.remove();}};
 window.addEventListener('message',receive);sessions.add(session);return session;
}
const sweep=()=>{for(const s of [...sessions])if(!s.root.isConnected)s.destroy();};
new MutationObserver(sweep).observe(document.documentElement,{childList:true,subtree:true});
document.addEventListener('toggle',e=>{if(e.target.matches?.('.ba-discussion')&&!e.target.open)for(const s of sessions)if(e.target.contains(s.root)){void s.flush().then(()=>s.stop());}},true);
window.addEventListener('pagehide',()=>{for(const s of sessions)s.stop();});
window.BookMathBoard={create,parse,encode,cleanState,samples};
})();
