/* Shared, lazy Typst editor for exercise text and discussion papers. */
(()=>{'use strict';
let loading=null,offlineUntil=0;
async function load(){
  if(window.BookPythonEditor)return;
  if(!loading)loading=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/_assist/assets/python-editor.js?v=20260921-typst-paste';script.onload=resolve;script.onerror=()=>{loading=null;reject(Error('编辑器加载失败'));};document.head.append(script);});
  await loading;
}
async function request(kind,code,line,column){
  if(Date.now()<offlineUntil)return {unavailable:true,detail:'Typst 语言服务暂不可用；仍可编辑、保存，稍后补全会自动重试。'};
  const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),11000);
  try{
    const response=await fetch('/_assist/typst/analysis',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:JSON.stringify({kind,code,line,column}),signal:abort.signal});
    const data=await response.json();if(!response.ok)throw Error(data.detail||'Typst 语言服务不可用');
    if(data.unavailable)offlineUntil=Date.now()+5000;
    return data;
  }catch{offlineUntil=Date.now()+5000;return {unavailable:true,detail:'Typst 语言服务暂不可用；仍可编辑、保存，稍后补全会自动重试。'};}
  finally{clearTimeout(timer);}
}
async function create(options){
  await load();if(!options.parent.isConnected||options.cancelled?.())return null;
  const focused=document.activeElement===options.textarea;
  const editor=window.BookPythonEditor.create({...options,language:'typst',languageName:'Typst',intelligence:'Tinymist · 本机语言服务',debugger:false,focusedAnalysis:true,request,onBreakpoints:()=>{},
    transformPaste:(text,context)=>{const pending=window.BookTypstPaste?.transform(text,context);if(pending&&options.intelStatus)options.intelStatus.textContent='检测到 LaTeX，正在转换为 Typst…';return pending;},
    onPasteStatus:message=>{if(options.intelStatus)options.intelStatus.textContent=message;}});
  const destroy=editor.destroy;editor.destroy=()=>{destroy();options.textarea.hidden=false;options.parent.classList.remove('ba-cm-mounted');};
  if(focused)editor.focus();return editor;
}
window.BookTypstEditor={create,load};
})();
