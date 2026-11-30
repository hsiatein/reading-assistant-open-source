/* Reuse the exercise Typst cache; render SVG as images, never as inline scripts. */
(()=>{'use strict';
const cache=new Map(),pending=new Map(),tokens=new WeakMap(),graphs=new WeakMap();
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
async function request(path,body){
 const r=await fetch('/_assist/'+path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:JSON.stringify(body)});
 const data=await r.json();if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'预览暂时不可用。');return data;
}
async function preview(kind,text,compile){
 const key=kind+'\0'+text;if(cache.has(key))return cache.get(key);
 const taskKey=key+'\0'+compile;
 if(!pending.has(taskKey))pending.set(taskKey,(async()=>{
  try{
   const data=await request(kind==='typst'?'notebooks/typst':'discussions/markdown',{text,...(kind==='typst'?{compile}:{})});
   if(kind==='typst'&&(!Array.isArray(data.pages)||!data.pages.length||!data.pages.every(p=>/^\/_assist\/notebooks\/typst\/[a-f0-9]{64}\/\d+\.svg$/.test(p))))throw Error('Typst 预览地址无效。');
   cache.set(key,data);if(cache.size>24)cache.delete(cache.keys().next().value);return data;
  }finally{pending.delete(taskKey);}
 })());
 return pending.get(taskKey);
}
async function render(target,post,{compile=false,onGraphSave=null,graphKey=null,editable=true,onGraphRuntime=null}={}){
 if(post.kind==='jsxgraph'){
  tokens.set(target,{});
  graphs.get(target)?.destroy();target.replaceChildren();
  if(!window.BookMathBoard){target.append(el('p','ba-discussion-error','数学画板组件未加载，源码仍保留。'),el('pre','',post.text));return false;}
  if(post.validation)target.append(el('p','ba-visual-diagnostic',window.BookVisualDelivery?.label(post.validation)||'源码已保存，验证状态未知。'));
  graphs.set(target,window.BookMathBoard.create({host:target,value:post.text,onSave:onGraphSave,draftKey:graphKey,editable,onRuntime:onGraphRuntime}));return true;
 }
 const token={};tokens.set(target,token);const kind=post.kind==='typst'?'typst':'markdown';
 const current=()=>tokens.get(target)===token&&target.isConnected;
 if(kind==='typst'&&!post.text.trim()){target.replaceChildren();return true;}
 target.textContent=kind==='typst'?'正在读取 Typst 预览…':'正在预览…';
 try{
  const data=kind==='markdown'&&typeof post.html==='string'?{html:post.html}:await preview(kind,post.text,compile);
  if(!current())return false;
  if(kind==='typst'){
   target.replaceChildren();for(const [i,url] of data.pages.entries()){const img=el('img','ba-discussion-typst-page');img.src=url;img.alt='Typst 纸条 · 第 '+(i+1)+' 页';target.append(img);}
   if(data.warnings)target.append(el('pre','ba-discussion-render-warning',data.warnings));
   const source=el('details','ba-discussion-source');source.append(el('summary','','查看 Typst 源码'),el('pre','',post.text));target.append(source);
  }else{
   target.innerHTML=data.html||'';target.querySelectorAll('a').forEach(a=>{a.target='_blank';a.rel='noopener noreferrer';});
   try{if(window.MathJax?.startup?.promise)await window.MathJax.startup.promise;if(current()){await window.MathJax?.typesetPromise?.([target]);window.BookAssistantMath?.install(target);}}catch{}
  }
  return true;
 }catch(error){
  if(!current())return false;
  const retry=el('button','ba-discussion-render-retry','重新渲染');retry.type='button';retry.onclick=()=>void render(target,post,{compile:true});
  target.replaceChildren(el('p','ba-discussion-error',error.message),retry);
  const source=el('details','ba-discussion-source');source.append(el('summary','','查看源码（内容仍保留）'),el('pre','',post.text));target.append(source);return false;
 }
}
window.BookDiscussionText={render,cancel:target=>{tokens.delete(target);graphs.get(target)?.destroy();graphs.delete(target);}};
})();
