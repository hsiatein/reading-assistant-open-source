/* Durable inline exercises. Code runs on the PC or in an isolated browser worker. */
(()=>{'use strict';
const main=document.querySelector('main'),context=document.getElementById('book-assistant-context');
if(!main||!context||!window.BookAssistantAnchors)return;
const cfg=JSON.parse(context.textContent),anchors=window.BookAssistantAnchors,views=new Map();
const languages={javascript:'JavaScript · 浏览器',typescript:'TypeScript · 浏览器',pyodide:'Python · 浏览器',c:'C · 浏览器',cpp:'C++ · 浏览器',python:'Python · 本机',julia:'Julia',rust:'Rust · 本机',rustwasm:'Rust · 浏览器（实验性）',wolfram:'Wolfram',verilator:'Verilog · Verilator',modelica:'Modelica',renode:'C · Renode',circuitjs:'CircuitJS'};
const persistent=['python','julia','rust','wolfram'];
const browserLanguages=['javascript','typescript','pyodide','c','cpp','rustwasm'];
const editable=[...persistent,...browserLanguages],capabilities=window.BookCodeCapabilities;
const available=language=>capabilities?.ready(language)??true;
const defaultCodeLanguage=()=>available('pyodide')?'pyodide':capabilities?.fallback()||'pyodide';
const kinds={markdown:'Markdown',typst:'Typst',code:'代码',jsxgraph:'数学画板'};
const cellTypes={text:'文本',code:'代码',jsxgraph:'数学画板'},textFormats={typst:'Typst',markdown:'Markdown'},defaultTextFormat='typst';
const id=()=>{const a=new Uint8Array(16);crypto.getRandomValues(a);return [...a].map(n=>n.toString(16).padStart(2,'0')).join('');};
const clone=v=>JSON.parse(JSON.stringify(v));
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const button=(text,fn,cls='')=>{const n=el('button',cls,text);n.type='button';n.onclick=fn;return n;};
const select=(values,value,fn)=>{const n=el('select');for(const [key,label] of Object.entries(values)){const o=el('option','',label);o.value=key;n.append(o);}n.value=value;n.onchange=()=>fn(n.value);return n;};
const field=(label,value,fn)=>{const n=el('textarea');n.value=value;n.setAttribute('aria-label',label);n.spellcheck=false;n.oninput=()=>fn(n.value);return n;};
const statusNames={queued:'排队中',running:'运行中',finished:'完成',error:'错误',interrupted:'已中断',stopped:'已停止',expired:'已过期',verifying:'独立验证中',completed:'批改完成',failed:'批改失败'};
let editorPromise=null,disposed=false;
async function api(path,body){const r=await fetch('/_assist/'+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw new Error(typeof data.detail==='string'?data.detail:'请求失败，请检查输入或稍后重试。');return data;}
async function math(node){try{await window.MathJax?.startup?.promise;await window.MathJax?.typesetPromise?.([node]);window.BookAssistantMath?.install(node);}catch{}}
function message(v,text,error=false){v.status.textContent=text;v.status.classList.toggle('is-error',error);}
function draftKey(v){return 'book-assistant:notebook:draft:'+v.row.id;}
function persist(v){try{localStorage.setItem(draftKey(v),JSON.stringify({revision:v.row.revision,document:v.doc}));}catch{message(v,'本机草稿空间不足，正在尝试保存到 NAS。',true);}}
function dirty(v){v.edit++;persist(v);message(v,'有未保存的编辑…');clearTimeout(v.saveTimer);v.saveTimer=setTimeout(()=>save(v).catch(e=>message(v,e.message,true)),750);}
async function save(v){
  await Promise.all([...v.cells.values()].map(c=>c.graph?.flush()));
  clearTimeout(v.saveTimer);
  if(v.conflict)throw new Error('发现另一页面的更新，请先处理冲突；本机草稿仍保留。');
  if(v.saving){await v.saving;if(v.saved!==v.edit)return save(v);return;}
  if(v.saved===v.edit)return;
  const at=v.edit,document=clone(v.doc),revision=v.row.revision;
  v.saving=api('notebooks/'+v.row.id,{revision,document}).then(data=>{
    v.row.revision=data.revision;v.saved=at;
    if(v.edit===at){try{localStorage.removeItem(draftKey(v));}catch{}message(v,'已保存 · v'+data.revision);}
    else persist(v);
  }).catch(error=>{if(error.message.includes('其他页面')){v.conflict=true;v.reconcile.hidden=false;}throw error;}).finally(()=>{v.saving=null;});
  await v.saving;if(v.saved!==v.edit)return save(v);
}
function mount(v){const t=anchors.target(v.doc.anchor);if(!t){main.append(v.node);return;}if(v.doc.anchor.edge==='before')t.before(v.node);else{let at=t;while(at.nextElementSibling?.matches('.ba-discussion,.ba-notebook')&&at.nextElementSibling!==v.node)at=at.nextElementSibling;at.after(v.node);}}
function syncHeading(v){if(v.doc.collapsed){v.cancelCellDrag?.();for(const c of v.cells.values())void c.graph?.flush().then(()=>c.graph.stop());}v.title.textContent=v.doc.title||'习题工作台';v.body.hidden=!!v.doc.collapsed;v.heading.setAttribute('aria-expanded',String(!v.doc.collapsed));v.heading.setAttribute('aria-label',(v.doc.collapsed?'展开':'收起')+'：'+v.title.textContent);v.head.classList.toggle('is-collapsed',!!v.doc.collapsed);}
function focused(v){return v.doc.cells.find(c=>c.id===v.selected)||v.doc.cells[0];}
function activeOutputs(v){const keys=new Set(v.doc.cells.map(c=>c.id));return Object.fromEntries(Object.entries(v.row.outputs||{}).filter(([key])=>keys.has(key)));}
function nextCell(v,cell){const next=v.doc.cells[v.doc.cells.indexOf(cell)+1];if(!next){addCell(v,cell.kind,cell.id);return;}choose(v,next.id);const view=v.cells.get(next.id);if(view.previewing)preview(v,view,false);view.graph?view.graph.focus():view.editor?view.editor.focus():view.source.focus();}
function choose(v,key){v.selected=key;for(const [k,c] of v.cells)c.node.classList.toggle('is-selected',k===key);const cell=focused(v);if(cell?.kind==='code'&&editable.includes(cell.language))v.kernel.value=cell.language;setBusy(v);}
function addCell(v,kind,after=v.selected){const cell={id:id(),kind:kind==='jsxgraph'?'jsxgraph':kind==='code'?'code':defaultTextFormat,language:defaultCodeLanguage(),source:'',folded:false};const at=v.doc.cells.findIndex(c=>c.id===after);v.doc.cells.splice(at<0?v.doc.cells.length:at+1,0,cell);dirty(v);drawCells(v);choose(v,cell.id);v.cells.get(cell.id).graph?.focus()||v.cells.get(cell.id).source.focus();}
function removeCell(v,cell){const at=v.doc.cells.indexOf(cell);v.doc.cells.splice(at,1);v.undo={cell:clone(cell),at};v.undoButton.hidden=false;dirty(v);drawCells(v);}
function reorderCell(v,cell,before){
  const at=v.doc.cells.indexOf(cell),rest=v.doc.cells.filter(c=>c!==cell),to=before===null?rest.length:rest.findIndex(c=>c.id===before);
  if(at<0||to<0||at===to)return false;
  rest.splice(to,0,cell);v.doc.cells=rest;dirty(v);drawCells(v);choose(v,cell.id);return true;
}
function moveCell(v,cell,delta){const at=v.doc.cells.indexOf(cell),to=at+delta;if(at<0||to<0||to>=v.doc.cells.length)return;const rest=v.doc.cells.filter(c=>c!==cell);reorderCell(v,cell,rest[to]?.id??null);}
function installCellSorting(v){
  v.cellHost.addEventListener('pointerdown',event=>{
    const handle=event.target.closest('.ba-nb-cell-drag'),c=handle&&v.cells.get(handle.closest('[data-cell-id]').dataset.cellId);
    if(!c||event.button!==0||event.isPrimary===false||v.doc.cells.length<2||v.cancelCellDrag)return;
    event.preventDefault();event.stopPropagation();handle.focus({preventScroll:true});choose(v,c.cell.id);
    const state={id:event.pointerId,x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,dragging:false,valid:false,before:null,frame:0};
    const line=el('div','ba-nb-cell-drop-line');line.hidden=true;line.setAttribute('aria-hidden','true');document.body.append(line);
    try{handle.setPointerCapture(state.id);}catch{}
    function locate(){
      const bounds=v.cellHost.getBoundingClientRect(),others=[...v.cellHost.children].filter(n=>n!==c.node);
      state.valid=!!others.length&&state.x>=bounds.left-24&&state.x<=bounds.right+24&&state.y>=bounds.top-32&&state.y<=bounds.bottom+32;
      line.hidden=!state.valid;if(!state.valid)return;
      const next=others.find(n=>{const r=n.getBoundingClientRect();return state.y<(r.top+r.bottom)/2;});
      state.before=next?.dataset.cellId??null;
      const y=next?next.getBoundingClientRect().top-8:others.at(-1).getBoundingClientRect().bottom+8;
      line.style.left=bounds.left+'px';line.style.width=bounds.width+'px';line.style.top=y+'px';
    }
    function tick(){
      if(!state.dragging)return;
      if(!v.node.isConnected||!c.node.isConnected||v.doc.collapsed){finish(true);return;}
      const full=v.node.classList.contains('ba-nb-fullscreen'),bounds=full?v.node.getBoundingClientRect():{top:0,bottom:innerHeight};
      const top=full?Math.max(bounds.top,v.head.getBoundingClientRect().bottom):0;
      const host=v.cellHost.getBoundingClientRect();
      const speed=state.x<host.left-24||state.x>host.right+24?0:state.y<top+60?-Math.min(20,Math.ceil((top+60-state.y)/4)):state.y>bounds.bottom-60?Math.min(20,Math.ceil((state.y-bounds.bottom+60)/4)):0;
      if(speed){if(full)v.node.scrollTop+=speed;else window.scrollBy(0,speed);}
      locate();state.frame=requestAnimationFrame(tick);
    }
    function move(e){
      if(e.pointerId!==state.id)return;state.x=e.clientX;state.y=e.clientY;
      if(!state.dragging&&Math.hypot(state.x-state.startX,state.y-state.startY)<6)return;
      e.preventDefault();
      if(!state.dragging){state.dragging=true;c.node.classList.add('is-dragging');document.body.classList.add('ba-nb-cell-drag-active');handle.setAttribute('aria-pressed','true');message(v,'拖到绿线位置，松开保存顺序 · Esc 取消');tick();}
      locate();
    }
    function finish(cancel=false){
      if(v.cancelCellDrag!==abort)return;
      v.cancelCellDrag=null;cancelAnimationFrame(state.frame);line.remove();c.node.classList.remove('is-dragging');document.body.classList.remove('ba-nb-cell-drag-active');handle.removeAttribute('aria-pressed');
      document.removeEventListener('pointermove',move,true);document.removeEventListener('pointerup',up,true);document.removeEventListener('pointercancel',cancelPointer,true);document.removeEventListener('keydown',key,true);window.removeEventListener('blur',abort);window.removeEventListener('pagehide',abort);handle.removeEventListener('lostpointercapture',abort);
      try{handle.releasePointerCapture(state.id);}catch{}
      if(!state.dragging)return;
      state.dragging=false;
      if(cancel||!state.valid){message(v,'已取消排序，块顺序未改变。');return;}
      if(reorderCell(v,c.cell,state.before))handle.focus({preventScroll:true});
      else message(v,'块顺序未改变。');
    }
    function up(e){if(e.pointerId!==state.id)return;state.x=e.clientX;state.y=e.clientY;if(state.dragging)locate();finish();}
    function cancelPointer(e){if(e.pointerId===state.id)finish(true);}
    function abort(){finish(true);}
    function key(e){if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finish(true);}}
    v.cancelCellDrag=abort;
    document.addEventListener('pointermove',move,{capture:true,passive:false});document.addEventListener('pointerup',up,true);document.addEventListener('pointercancel',cancelPointer,true);document.addEventListener('keydown',key,true);window.addEventListener('blur',abort);window.addEventListener('pagehide',abort);handle.addEventListener('lostpointercapture',abort);
  });
}
function setBusy(v){if(!v.runAll)return;const busy=['running','queued'].includes(v.row.batch?.status)||v.starting||!!v.localBatch,cell=focused(v);v.runAll.disabled=!!busy||v.doc.cells.some(c=>c.kind==='code'&&c.source.trim()&&!available(c.language));v.runSelected.disabled=!!busy||(cell?.kind==='code'&&!available(cell.language));v.stop.disabled=!busy;v.node.classList.toggle('is-running',!!busy);for(const c of v.cells.values()){const ready=c.cell.kind!=='code'||available(c.cell.language);c.run.disabled=!!busy||!ready;c.run.title=ready?'运行单元格 · Ctrl+Enter':capabilities?.info(c.cell.language)?.detail||'计算服务未连接';capabilities?.apply(c.languageSelect,languages);}capabilities?.apply(v.kernel,languages);}
async function run(v,mode='cell',cell=focused(v)){
  if(v.starting||v.localBatch||['running','queued'].includes(v.row.batch?.status))return;
  if(mode==='cell'&&cell?.kind!=='code'){await preview(v,v.cells.get(cell?.id),true);return;}
  v.starting=true;setBusy(v);
  try{const at=v.doc.cells.indexOf(cell),selected=mode==='all'?v.doc.cells:mode==='above'?v.doc.cells.slice(0,at+1):mode==='below'?v.doc.cells.slice(at):[cell];const unavailable=selected.find(c=>c.kind==='code'&&c.source.trim()&&!available(c.language));if(unavailable)throw new Error(languages[unavailable.language]+'：'+(capabilities?.info(unavailable.language)?.detail||'计算服务未连接'));for(const item of selected)if(item.kind!=='code'&&!await preview(v,v.cells.get(item.id),true))return;await save(v);const codes=selected.filter(c=>c.kind==='code'&&c.source.trim());if(!codes.length)return;if(codes.some(c=>browserLanguages.includes(c.language))){await browserQueue(v,clone(codes),v.row.revision);return;}v.row.batch=await api('notebooks/'+v.row.id+'/run',{revision:v.row.revision,mode,cell:cell?.id||null});message(v,'已提交到本机代码服务…');await refresh(v);}
  catch(e){message(v,e.message,true);}finally{v.starting=false;setBusy(v);schedule(v,350);}
}
async function stop(v){if(v.localBatch)v.localBatch.cancelled=true;for(const k of Object.values(v.browserKernels||{}))k.stop();try{if(['running','queued'].includes(v.row.batch?.status)){v.row.batch=await api('notebooks/'+v.row.id+'/stop',{});await refresh(v);}message(v,'已中断；浏览器变量已清空，代码与输出保留。');}catch(e){message(v,e.message,true);}setBusy(v);refreshTypeDiagnostics(v);}
function refreshTypeDiagnostics(v){for(const c of v.cells.values())if(['typescript','c','cpp','rustwasm'].includes(c.cell.language))c.editor?.diagnostics?.();}
async function kernel(v,action){try{await save(v);if(browserLanguages.includes(v.kernel.value)){v.browserKernels?.[v.kernel.value]?.reset();}else await api('notebooks/'+v.row.id+'/kernel',{language:v.kernel.value,action});message(v,action==='interrupt'?'已发送中断请求':'内核已关闭；此语言的变量已清空，代码与输出保留。');await kernelStates(v);refreshTypeDiagnostics(v);}catch(e){message(v,e.message,true);}}
async function browserQueue(v,cells,revision){
  const queue=v.localBatch={cancelled:false};v.browserOutputs=v.browserOutputs||{};
  try{for(const cell of cells){
    if(queue.cancelled)break;
    if(browserLanguages.includes(cell.language)){
      const engine=await capabilities.engine(cell.language);if(queue.cancelled)break;v.browserKernels=v.browserKernels||{};const browserKernel=v.browserKernels[cell.language]||(v.browserKernels[cell.language]=engine.create({onProgress:text=>message(v,text)}));
      const run={id:id(),cell:cell.id,language:cell.language,source:cell.source,status:'running',result:{},version:0};v.browserOutputs[cell.id]=run;v.row.outputs[cell.id]=run;drawOutput(v,v.cells.get(cell.id));message(v,languages[cell.language]+' 正在启动…');
      let result;try{result=await browserKernel.run(cell.source,{cellId:cell.id,stdin:cell.stdin||''});}catch(error){const state=browserKernel.state();result={status:'error',outputs:[{type:'error',text:error.message}],detail:error.message,count:Math.max(1,state.count),generation:state.generation};}
      const {status,outputs,detail='',count,generation}=result;
      run.status=status;run.result={status,outputs,detail,count,generation,runtime:'browser',stdin:cell.stdin||''};drawOutput(v,v.cells.get(cell.id));
      try{v.row.outputs[cell.id]=await api('notebooks/'+v.row.id+'/browser-runs',{id:run.id,cell:cell.id,revision,result:{status,outputs,detail,count,generation}});delete v.browserOutputs[cell.id];}
      catch(error){message(v,'浏览器已运行，但结果未保存：'+error.message,true);throw error;}
      if(status!=='finished'){message(v,detail||'运行遇到错误，后续单元格未执行。',true);return;}
      window.BookCompanion?.trigger('code',languages[cell.language]+' 单元格运行完成；不代表解答正确',run.id);
    }else{
      v.row.batch=await api('notebooks/'+v.row.id+'/run',{revision,mode:'cell',cell:cell.id});
      do{await new Promise(resolve=>setTimeout(resolve,350));await refresh(v);}while(!queue.cancelled&&['running','queued'].includes(v.row.batch?.status));
      if(v.row.batch?.status!=='finished')return;
    }
  }if(!queue.cancelled)message(v,'运行队列结束；浏览器结果已保存。');}
  finally{v.localBatch=null;setBusy(v);kernelStates(v);refreshTypeDiagnostics(v);}
}
async function restartAll(v){
  if(!confirm('重启本习题使用的语言内核，再按从上到下的顺序运行全部代码？现有变量会清空，旧输出和答案版本仍保留。'))return;
  try{await save(v);await stop(v);for(const language of new Set(v.doc.cells.filter(c=>c.kind==='code').map(c=>c.language)))if(persistent.includes(language))await api('notebooks/'+v.row.id+'/kernel',{language,action:'restart'});await run(v,'all');}catch(e){message(v,e.message,true);}
}
async function loadEditor(){if(window.BookTypstEditor)return window.BookTypstEditor.load();if(window.BookPythonEditor)return;if(!editorPromise)editorPromise=new Promise((resolve,reject)=>{const s=el('script');s.src='/_assist/assets/python-editor.js?v=20260921-typst-paste';s.onload=resolve;s.onerror=()=>{editorPromise=null;reject(new Error('编辑器未能加载'));};document.head.append(s);});await editorPromise;}
async function codeEditor(v,view){
  if(view.cell.kind==='typst'&&!view.editor&&window.BookTypstEditor){
    try{view.editor=await window.BookTypstEditor.create({parent:view.editorHost,textarea:view.source,signature:view.signature,intelStatus:view.intel,tooltipParent:view.node,
      cancelled:()=>view.cell.kind!=='typst'||!view.node.isConnected,
      onChange:code=>{view.source.value=code;view.cell.source=code;dirty(v);},onRun:()=>run(v,'cell',view.cell),onAdvance:()=>run(v,'cell',view.cell).then(()=>nextCell(v,view.cell)),
      onPaste:event=>{const file=[...event.clipboardData?.items||[]].find(i=>i.type.startsWith('image/'))?.getAsFile();if(!file)return false;event.preventDefault();void upload(v,view,file);return true;}});
    }catch{view.intel.textContent='Typst 普通编辑器 · 源码仍可编辑保存';}return;
  }
  if(view.cell.kind!=='code'||!editable.includes(view.cell.language)||view.editor)return;
  const lang=view.cell.language;
  try{await loadEditor();if(!view.node.isConnected||view.cell.language!==lang)return;
    view.editor=window.BookPythonEditor.create({language:lang,languageName:lang==='javascript'?'JavaScript':languages[lang],intelligence:lang==='rustwasm'?'rustc 类型与借用诊断 · 基础补全':['c','cpp'].includes(lang)?'Clang · 首次运行后语义补全':lang==='typescript'?'TypeScript 类型检查与补全':lang==='pyodide'?'浏览器 Python · 基础补全，运行后 Jedi':lang==='javascript'?'浏览器语法检查与基础补全':'本机内核与语言服务',debugger:false,
      parent:view.editorHost,textarea:view.source,signature:view.signature,intelStatus:view.intel,tooltipParent:view.node,
      onChange:code=>{view.source.value=code;view.cell.source=code;dirty(v);stale(v,view);},onBreakpoints:()=>{},onRun:()=>run(v,'cell',view.cell),onAdvance:()=>run(v,'cell',view.cell).then(()=>nextCell(v,view.cell)),
      request:async(kind,code,line,column)=>{
        if(browserLanguages.includes(lang)){const engine=await capabilities.engine(lang);const kernel=v.browserKernels?.[lang];return (kernel?.analysis?kernel:engine).analysis(kind,code,line,column,{cellId:view.cell.id});}
        if(!available(lang))return {unavailable:true};
        if(kind==='complete'){
          const lines=code.split('\n'),cursor=lines.slice(0,line-1).reduce((n,s)=>n+s.length+1,0)+[...lines[line-1]].slice(0,column).join('').length;
          try{const result=await api('notebooks/'+v.row.id+'/complete',{language:lang,code,cursor});
            const before=code.slice(result.cursor_start??cursor,cursor),word=code.slice(0,cursor).match(/[\\\p{L}\p{N}_!]*$/u)?.[0]||'';
            return {items:(result.matches||[]).map(s=>({label:s,type:'variable',detail:'当前内核',insertText:before.length>word.length&&s.startsWith(before.slice(0,-word.length||undefined))?s.slice(before.length-word.length):s}))};
          }catch{/* A powered-off PC leaves source editing usable. */}
        }
        return api(lang+'/analysis',{kind,code,line,column});
      }});
  }catch{view.intel.textContent='普通编辑器 · Ctrl+Enter 运行';}
}
async function preview(v,c,show,{remember=true,compile=true}={}){
  if(!c||c.cell.kind==='code')return false;
  if(c.cell.kind==='jsxgraph'){if(show)return c.graph.run();c.graph.stop();return true;}
  const token=c.previewToken=(c.previewToken||0)+1;
  c.previewing=show;c.editorHost.hidden=show;c.markdown.hidden=!show;c.previewButton.textContent=(show?'编辑 ':'预览 ')+kinds[c.cell.kind];
  if(remember&&!!c.cell.preview!==show){c.cell.preview=show;dirty(v);}
  if(!show){if(remember)(c.editor||c.source).focus();return true;}
  const source=c.cell.source,kind=c.cell.kind,key=kind+'\0'+source;
  try{
    if(c.previewCache?.key!==key)c.markdown.textContent=kind==='typst'?'正在读取 Typst 预览…':'正在渲染…';
    const data=c.previewCache?.key===key?c.previewCache.data:await api('notebooks/'+kind,{text:source,...(kind==='typst'?{compile}:{})});
    if(token!==c.previewToken||c.cell.source!==source||v.cells.get(c.cell.id)!==c)return false;
    c.previewCache={key,data};
    if(kind==='typst'){
      c.markdown.replaceChildren();data.pages.forEach((url,i)=>{const img=el('img','ba-nb-typst-page');img.src=url;img.alt='Typst 第 '+(i+1)+' 页';c.markdown.append(img);});
      if(data.warnings)c.markdown.append(el('pre','ba-nb-render-warning',data.warnings));
    }else{c.markdown.innerHTML=data.html;await math(c.markdown);}
    return true;
  }catch(e){if(token===c.previewToken&&v.cells.get(c.cell.id)===c){c.markdown.replaceChildren(el('pre','ba-nb-error',e.message),button('重新渲染',()=>preview(v,c,true)));}return false;}
}
async function upload(v,c,file){if(!file||!file.type.startsWith('image/'))return;if(file.size>8*1024*1024){message(v,'图片请小于 8 MB。',true);return;}try{const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(file);});const result=await api('discussions/images',{images:[data]});const path='/_assist/images/'+result.images[0],insert=c.cell.kind==='typst'?'\n#image("'+path+'", width: 100%)\n':'\n![作答图片]('+path+')\n';if(c.editor){c.editor.insert(insert);await Promise.resolve();}else{c.source.setRangeText(insert,c.source.selectionStart,c.source.selectionEnd,'end');c.cell.source=c.source.value;}dirty(v);await preview(v,c,false);}catch(e){message(v,e.message,true);}}
function stale(v,c){const run=v.row.outputs?.[c.cell.id];const modified=run&&(run.source!==c.cell.source||run.language!==c.cell.language||['c','cpp','rustwasm'].includes(c.cell.language)&&(run.result?.stdin||'')!==(c.cell.stdin||''));const generation=v.kernels?.[c.cell.language]?.generation;const previous=run?.result?.generation;const lost=run&&editable.includes(c.cell.language)&&(v.kernels?.[c.cell.language]?.state==='absent'||generation&&previous&&generation!==previous);c.mark.textContent=modified?'已修改 · 输出来自旧代码':lost?'历史输出 · 所属内核已结束':run?.status==='running'?(browserLanguages.includes(c.cell.language)?'正在浏览器运行':'正在本机运行'):'';c.node.classList.toggle('is-stale',!!modified||!!lost);}
function drawCell(v,cell){
  const c={cell,kind:cell.kind,language:cell.language,node:el('section','ba-nb-cell'),editor:null,previewing:false,outputKey:''};c.node.dataset.cellId=cell.id;c.node.onclick=()=>choose(v,c.cell.id);
  const head=el('div','ba-nb-cell-head');c.count=el('span','ba-nb-count','[ ]');
  c.dragHandle=button('⠿',()=>{},'ba-nb-cell-drag');c.dragHandle.title='拖动调整块顺序 · Alt+↑ / Alt+↓ 移动 · Esc 取消';c.dragHandle.setAttribute('aria-label','拖动调整块顺序');
  c.dragHandle.addEventListener('keydown',e=>{if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.isComposing&&['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();e.stopPropagation();moveCell(v,cell,e.key==='ArrowUp'?-1:1);c.dragHandle.focus({preventScroll:true});}});
  const changeKind=value=>{if(value===cell.kind)return;if(value==='code')cell.language=defaultCodeLanguage();cell.kind=value;cell.preview=false;dirty(v);drawCells(v);};
  const type=select(cellTypes,['code','jsxgraph'].includes(cell.kind)?cell.kind:'text',value=>changeKind(value==='text'?defaultTextFormat:value));type.setAttribute('aria-label','单元格类型');
  const format=select(textFormats,cell.kind==='code'?defaultTextFormat:cell.kind,changeKind);format.setAttribute('aria-label','文本格式');format.hidden=['code','jsxgraph'].includes(cell.kind);
  const lang=c.languageSelect=select(languages,cell.language,value=>{if(!available(value)){lang.value=cell.language;return;}cell.language=value;dirty(v);drawCells(v);});lang.setAttribute('aria-label','代码语言');lang.hidden=cell.kind!=='code';
  c.run=button('▶',()=>run(v,'cell',cell));c.run.title=cell.kind==='code'?'运行单元格 · Ctrl+Enter':'渲染 '+kinds[cell.kind];
  c.mark=el('span','ba-nb-stale');
  const more=el('details','ba-nb-cell-menu'),summary=el('summary','','⋯');summary.setAttribute('aria-label','单元格操作');more.append(summary);
  more.append(button('运行到这里',()=>{more.open=false;run(v,'above',cell);}),button('从这里往下运行',()=>{more.open=false;run(v,'below',cell);}),button('向上移动',()=>moveCell(v,cell,-1)),button('向下移动',()=>moveCell(v,cell,1)),button('在后面加文本',()=>addCell(v,'text',cell.id)),button('在后面加代码',()=>addCell(v,'code',cell.id)),button('在后面加画板',()=>addCell(v,'jsxgraph',cell.id)));
  head.append(c.dragHandle,c.count,c.run,type,format,lang,c.mark,more,button('删除此格',()=>removeCell(v,cell),'ba-nb-delete'));c.node.append(head);
  c.editorHost=el('div','ba-nb-editor');c.source=field('单元格内容',cell.source,value=>{cell.source=value;dirty(v);stale(v,c);});c.source.maxLength=60000;c.source.rows=cell.kind==='markdown'?5:7;
  c.source.addEventListener('keydown',e=>{if(e.isComposing||e.keyCode===229||e.defaultPrevented)return;if(e.key==='Enter'&&(e.ctrlKey||e.metaKey||e.shiftKey)){e.preventDefault();if(e.repeat)return;run(v,'cell',cell).then(()=>{if(e.shiftKey)nextCell(v,cell);});}else if(e.key==='Tab'){e.preventDefault();c.source.setRangeText('    ',c.source.selectionStart,c.source.selectionEnd,'end');cell.source=c.source.value;dirty(v);}});
  c.editorHost.append(c.source);c.signature=el('div','ba-python-signature');c.signature.hidden=true;c.intel=el('small','ba-nb-intel');c.markdown=el('div','ba-nb-markdown');c.markdown.hidden=true;
  c.node.append(c.editorHost,c.signature,c.intel,c.markdown);
  if(cell.kind==='jsxgraph'){
    c.source.hidden=true;c.graph=window.BookMathBoard.create({host:c.editorHost,value:cell.source,onChange:text=>{cell.source=text;c.source.value=text;dirty(v);}});
    c.output=el('div');c.outputToggle=button('',()=>{});c.output.hidden=c.outputToggle.hidden=true;c.feedback=el('div','ba-nb-cell-feedback');c.feedback.hidden=true;
    c.node.append(button('请 AI 检查或补图',()=>{v.grading.open=true;v.gradeQuestion.value='请重点检查数学画板 '+cell.id+'；结合题目和我的作答说明图形的含义，必要时在该格 proposal 中给出完整的 JSXGraph 画板 JSON 建议，保留稳定对象 id，等待我确认后采用。';v.gradeQuestion.focus();v.grading.scrollIntoView({block:'nearest'});}),c.feedback);return c;
  }
  if(cell.kind==='code'&&['c','cpp','rustwasm'].includes(cell.language)){const input=el('details'),label=el('summary','','程序输入 · stdin（运行前填写）');c.stdin=field(cell.language==='rustwasm'?'Rust 程序输入':'C/C++ 程序输入',cell.stdin||'',value=>{cell.stdin=value;dirty(v);stale(v,c);});c.stdin.maxLength=16000;c.stdin.rows=3;input.append(label,c.stdin);c.node.append(input);}
  const tools=el('div','ba-nb-inline-tools');
  if(cell.kind!=='code'){
    c.previewButton=button('预览 '+kinds[cell.kind],()=>preview(v,c,!c.previewing));
    const input=el('input');input.type='file';input.accept='image/png,image/jpeg,image/webp';input.hidden=true;input.onchange=()=>{upload(v,c,input.files[0]);input.value='';};
    tools.append(c.previewButton,button('插入图片',()=>input.click()),input,el('small','',cell.kind==='typst'?'Typst · 粘贴 LaTeX 公式自动转换 · 本机编译，预览自动缓存':'支持 Markdown、$行内公式$、$$独立公式$$，可粘贴图片'));
    if(cell.kind==='typst')tools.append(button('补全',()=>c.editor?.complete()),button('参数',()=>c.editor?.signature()),button('定义',()=>c.editor?.definition()));
    c.source.addEventListener('paste',e=>{const f=[...e.clipboardData.items].find(i=>i.type.startsWith('image/'))?.getAsFile();if(f){e.preventDefault();upload(v,c,f);}});
  }else{tools.append(button('补全',()=>c.editor?.complete()),el('small','',['c','cpp','rustwasm'].includes(cell.language)?(cell.language==='rustwasm'?'rustc 1.96.0-dev · edition 2024 · 每格完整 fn main，独立运行 · Ctrl+Enter 运行':'Clang 8.0.1 · C17/C++17 · 每格完整 main 程序，独立运行 · Ctrl+Enter 运行'):browserLanguages.includes(cell.language)?'浏览器运行 · 本页跨格保留变量，刷新或中断后清空 · Ctrl+Enter 运行':persistent.includes(cell.language)?'变量保留在本习题内核中 · Ctrl+Enter 运行':'独立实验 · 每次运行重新编译／模拟'));}
  c.output=el('div','ba-nb-output');c.output.hidden=true;
  c.outputToggle=button('折叠输出',()=>{cell.folded=!cell.folded;c.output.hidden=cell.folded;c.outputToggle.textContent=cell.folded?'展开输出':'折叠输出';dirty(v);});c.outputToggle.hidden=true;
  c.feedback=el('div','ba-nb-cell-feedback');c.feedback.hidden=true;
  c.node.append(tools,c.outputToggle,c.output,c.feedback);return c;
}
function drawCells(v){
  v.cancelCellDrag?.();
  const old=new Map(v.cells);v.cells.clear();
  v.doc.cells.forEach((cell,index)=>{
    let c=old.get(cell.id);old.delete(cell.id);
    // Keep unchanged DOM/editor instances so unrelated edits preserve previews, selections and undo history.
    const reused=c&&c.kind===cell.kind&&c.language===cell.language&&c.source.value===cell.source&&(!c.stdin||c.stdin.value===(cell.stdin||''));
    if(!reused){c?.editor?.destroy();c?.node.remove();c=drawCell(v,cell);}
    else{Object.assign(c.cell,cell);v.doc.cells[index]=c.cell;}
    v.cells.set(cell.id,c);
    if(v.cellHost.children[index]!==c.node){const before=v.cellHost.children[index]||null;if(v.cellHost.moveBefore&&c.node.parentNode===v.cellHost)v.cellHost.moveBefore(c.node,before);else v.cellHost.insertBefore(c.node,before);}
    c.dragHandle.disabled=v.doc.cells.length<2;c.dragHandle.setAttribute('aria-label','拖动调整第 '+(index+1)+' 块的顺序');
    if(!reused)codeEditor(v,c);
    if(!['code','jsxgraph'].includes(cell.kind)&&(!reused||c.previewing!==!!cell.preview))preview(v,c,!!cell.preview,{remember:false,compile:false});
    drawOutput(v,c);
  });
  for(const c of old.values()){c.previewToken++;c.editor?.destroy();c.node.remove();}
  choose(v,v.selected);setBusy(v);drawGrades(v,true);
}
function stripAnsi(text){return String(text).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');}
function dataPlot(data){
  const host=el('div','ba-nb-plot');
  if(data.kind==='plot'&&data.rows?.length){const sel=select(Object.fromEntries(data.names.slice(1).map((n,i)=>[String(i+1),n])),'1',draw);const canvas=el('canvas');canvas.width=900;canvas.height=300;host.append(sel,canvas);function draw(){const ctx=canvas.getContext('2d'),rows=data.rows,index=Number(sel.value),xs=rows.map(r=>r[0]),ys=rows.map(r=>r[index]),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys);ctx.fillStyle='#fff';ctx.fillRect(0,0,900,300);ctx.strokeStyle='#246c60';ctx.beginPath();rows.forEach((r,i)=>{const x=40+(r[0]-xmin)/(xmax-xmin||1)*840,y=265-(r[index]-ymin)/(ymax-ymin||1)*240;i?ctx.lineTo(x,y):ctx.moveTo(x,y);});ctx.stroke();ctx.fillStyle='#555';ctx.font='14px sans-serif';ctx.fillText(data.names[index]+': '+ymin.toPrecision(4)+' … '+ymax.toPrecision(4),40,18);ctx.fillText('t: '+xmin+' … '+xmax,40,292);}draw();return host;}
  if(data.kind==='wave'&&data.signals?.length){const canvas=el('canvas');canvas.width=1000;canvas.height=Math.min(32,data.signals.length)*40+30;const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.font='13px monospace';for(const [i,s] of data.signals.slice(0,32).entries()){const y=i*40+25;ctx.fillStyle='#444';ctx.fillText(s.name.slice(-28),4,y);ctx.strokeStyle='#246c60';ctx.beginPath();const vals=s.values;for(let j=0;j<vals.length;j++){const [t,val]=vals[j],x=230+t/Math.max(1,data.end)*750,next=230+(vals[j+1]?.[0]??data.end)/Math.max(1,data.end)*750,high=val==='1',yy=y+(high?-12:8);if(j)ctx.lineTo(x,yy);else ctx.moveTo(x,yy);ctx.lineTo(next,yy);if(s.width>1&&next-x>35)ctx.fillText(val,x+3,y);}ctx.stroke();}host.append(el('small','','时间单位 '+data.timescale),canvas);return host;}
  host.append(el('pre','',JSON.stringify(data,null,2)));return host;
}
function drawOutput(v,c){
  if(!c)return;
  if(c.cell.kind!=='code'){c.output.hidden=true;c.outputToggle.hidden=true;return;}
  const run=v.row.outputs?.[c.cell.id];stale(v,c);if(!run){c.count.textContent='[ ]';return;}
  const result=run.result||{},key=JSON.stringify([run.status,result]);c.count.textContent=run.status==='running'?'[*]':'['+(result.count??'·')+']';c.count.title=statusNames[run.status]||run.status;
  if(c.outputKey===key)return;c.outputKey=key;c.output.replaceChildren();c.outputToggle.hidden=false;c.output.hidden=c.cell.folded;c.outputToggle.textContent=c.cell.folded?'展开输出':'折叠输出';
  for(const [index,item] of (result.outputs||[]).entries()){
    if(item.type==='stream'||item.type==='error'){c.output.append(el('pre',item.type==='error'?'ba-nb-error':'',stripAnsi(item.text)));continue;}
    if(item.type==='circuit'){const frame=el('iframe');frame.title='CircuitJS 电路实验';frame.src='/_assist/hardware/circuit/circuitjs.html?'+new URLSearchParams({cct:item.source,lang:'zh',hideInfoBox:'true'});frame.setAttribute('sandbox','allow-scripts allow-same-origin');frame.className='ba-nb-visual';c.output.append(frame,button('把当前电路保存回单元格',async()=>{try{const code=frame.contentWindow.CircuitJS1?.exportCircuit();if(!code)throw new Error('电路尚未就绪。');c.cell.source=c.source.value=code;dirty(v);await save(v);stale(v,c);}catch(e){message(v,e.message,true);}}));continue;}
    const data=item.data||{};
    if(data['image/png']||data['image/jpeg']){const mime=data['image/png']?'image/png':'image/jpeg',im=el('img');im.src='data:'+mime+';base64,'+data[mime];im.alt='单元格图形输出';c.output.append(im);}
    else if(data['text/html']||data['image/svg+xml']){const frame=el('iframe','ba-nb-visual');frame.title='单元格可视化输出';frame.setAttribute('sandbox','allow-scripts');frame.referrerPolicy='no-referrer';frame.src='/_assist/notebooks/'+v.row.id+'/runs/'+run.id+'/visual?item='+index;c.output.append(frame);}
    else if(data['text/latex']){const n=el('div','ba-nb-math',String(data['text/latex']));c.output.append(n);math(n);}
    else if(data['application/json'])c.output.append(dataPlot(data['application/json']));
    else if(data['text/plain'])c.output.append(el('pre','',stripAnsi(data['text/plain'])));
  }
  if(result.detail)c.output.append(el('p',run.status==='error'?'ba-nb-error':'',result.detail));
  if(!c.output.childNodes.length)c.output.append(el('small','','本单元格没有显示输出。'));
}
async function applyProposal(v,grade,item){
  try{const snapshot=await api('notebooks/'+v.row.id+'/grades/'+grade.id),old=snapshot.document.cells.find(c=>c.id===item.cell_id),cell=v.doc.cells.find(c=>c.id===item.cell_id);if(!cell)throw new Error('原单元格已删除。');
    const panel=v.cells.get(cell.id).feedback;const review=el('div','ba-nb-proposal');review.append(el('strong','','采用建议前请检查'),el('small','',old.source!==cell.source?'此单元格在提交批改后已有修改，下面保留当前内容供比较。':'采用后会保存一个新版本，原答案可从版本记录恢复。'),el('pre','',cell.source),el('span','','建议版本'),el('pre','',item.proposal));
    review.append(button('采用这个建议',async()=>{await save(v);cell.source=item.proposal;dirty(v);await save(v);drawCells(v);}),button('取消',()=>review.remove()));panel.append(review);
  }catch(e){message(v,e.message,true);}
}
function gradeReplyForm(v,grade){
  const key=draftKey(v)+':reply:'+grade.id;
  v.replyDrafts??=new Map();v.replyOpen??=new Map();v.replyTargets??=new Map();
  if(!v.replyTargets.has(grade.id)){let target=null;try{target=localStorage.getItem(key+':cell');}catch{}v.replyTargets.set(grade.id,target);}
  if(!v.replyDrafts.has(grade.id)){let draft='';try{draft=localStorage.getItem(key)||'';}catch{}v.replyDrafts.set(grade.id,draft);}
  const box=el('details','ba-nb-grade-reply');box.open=v.replyOpen.get(grade.id)||false;
  box.append(el('summary','','回复／质疑这次批改'));
  const input=field('回复这次批改',v.replyDrafts.get(grade.id),value=>{v.replyDrafts.set(grade.id,value);try{if(value)localStorage.setItem(key,value);else localStorage.removeItem(key);}catch{}});
  input.maxLength=4000;input.rows=3;input.disabled=!!v.replySubmitting;input.placeholder='指出哪一处批注有误，或解释你的原意…';
  const scope=el('small');const setTarget=cell=>{v.replyTargets.set(grade.id,cell);scope.textContent=cell?'正在回复选定单元格的批注，其他格的批注也会提供给 AI。':'正在回复整份评价，包含所有单元格的批注。';try{if(cell)localStorage.setItem(key+':cell',cell);else localStorage.removeItem(key+':cell');}catch{}};setTarget(v.replyTargets.get(grade.id));
  const status=el('small');status.setAttribute('role','status');
  const submit=button('发送回复，请 AI 复核',async()=>{
    const question=input.value.trim();if(!question){status.textContent='请填写要回复的内容。';input.focus({preventScroll:true});return;}
    if(v.replySubmitting)return;v.replySubmitting=true;input.disabled=true;
    for(const b of v.node.querySelectorAll('.ba-nb-reply-submit'))b.disabled=true;
    status.textContent='正在发送…';
    try{
      const result=await api('notebooks/'+v.row.id+'/grades/'+grade.id+'/reply',{question,cell_id:v.replyTargets.get(grade.id)||null});
      v.replyDrafts.delete(grade.id);v.replyOpen.set(grade.id,false);input.value='';setTarget(null);try{localStorage.removeItem(key);}catch{}
      v.companionGradeIds??=new Set();if(result.id)v.companionGradeIds.add(result.id);
      message(v,'回复已提交，AI 正在结合原作答与全部批注复核。');status.textContent='回复已提交。';
      await refresh(v);schedule(v,400);
    }catch(e){status.textContent=e.message;message(v,e.message,true);}
    finally{v.replySubmitting=false;input.disabled=false;for(const b of v.node.querySelectorAll('.ba-nb-reply-submit'))b.disabled=(v.row.grades||[]).some(g=>['verifying','running'].includes(g.status));}
  },'ba-nb-reply-submit');
  submit.disabled=!!v.replySubmitting||(v.row.grades||[]).some(g=>['verifying','running'].includes(g.status));
  box.append(el('small','','结合这次原作答、总评、每格批注与修改建议、此前追问复核。当前答案的后续编辑请另行提交批改。'),scope,button('回复整份评价',()=>setTarget(null)),input,submit,status);
  box.addEventListener('toggle',()=>{if(box.isConnected)v.replyOpen.set(grade.id,box.open);});
  return {node:box,open:cell=>{setTarget(cell);v.replyOpen.set(grade.id,true);box.open=true;box.closest('.ba-nb-grade').open=true;box.scrollIntoView({block:'nearest',behavior:'smooth'});input.focus({preventScroll:true});}};
}
function drawGrades(v,force=false){
  const key=JSON.stringify(v.row.grades);if(!force&&key===v.gradeKey)return;v.gradeKey=key;
  const expanded=new Map([...v.gradeReports.children].map(card=>[card.dataset.gradeId,card.open]));
  const previousLatest=v.gradeLatest,latest=v.row.grades?.[0]?.id;v.gradeLatest=latest;
  for(const c of v.cells.values()){c.feedback.replaceChildren();c.feedback.hidden=true;}
  v.gradeReports.replaceChildren();
  for(const grade of v.row.grades||[]){const card=el('details','ba-nb-grade');card.dataset.gradeId=grade.id;
    card.open=grade.id===previousLatest&&grade.id!==latest?false:(expanded.get(grade.id)??grade.id===latest);
    const head=el('summary','',(grade.id===latest?'最新批改':'历史批改')+(grade.reply_to?' · 回复复核':'')+' · v'+grade.revision+' · '+(statusNames[grade.status]||grade.status)+(grade.revision!==v.row.revision?' · 当前答案已更新':''));card.append(head);
    if(grade.reply_to){const question=el('div','ba-nb-review-question');question.append(el('strong','','我的回复'),el('p','',grade.question));card.append(question);}
    const reply=grade.status==='completed'?gradeReplyForm(v,grade):null;
    let typeset=false;const renderMath=()=>{if(card.open&&!typeset){typeset=true;math(card);}};card.addEventListener('toggle',renderMath);
    if(grade.status==='completed'){const names={correct:'正确',partial:'部分正确',incorrect:'有误',ungraded:'未能判断'},kinds={standard:'正确 · 标准解',alternative:'正确 · 替代／开放解'},feedback=grade.feedback||{};const label=feedback.verdict==='correct'?(kinds[feedback.solution_kind]||names.correct):(names[feedback.verdict]||'未提供明确结论');card.append(el('div','ba-nb-verdict','AI 对整份作答的判定：'+label));}
    const body=el('div');body.innerHTML=grade.feedback?.html||grade.html||'';card.append(body);
    card.append(button('查看这次作答快照',async()=>{try{const snap=await api('notebooks/'+v.row.id+'/grades/'+grade.id);showSnapshot(v,snap.document,'批改提交 v'+grade.revision,false);}catch(e){message(v,e.message,true);}}));
    for(const item of grade.feedback?.cells||[]){const c=v.cells.get(item.cell_id);const target=el('div','ba-nb-feedback-item');const n=el('div');n.innerHTML=item.html;target.append(el('small','','AI 对 v'+grade.revision+' 的反馈'),n);if(item.proposal!==undefined)target.append(button('查看修改建议',()=>applyProposal(v,grade,item)));if(reply)target.append(button('回复这条批注',()=>reply.open(item.cell_id)));if(c&&grade===(v.row.grades||[])[0]){c.feedback.hidden=false;c.feedback.append(target);math(target);}else{target.prepend(button('跳到单元格',()=>{c?.node.scrollIntoView({block:'center',behavior:'smooth'});if(c)choose(v,c.cell.id);}));card.append(target);}}
    if(reply)card.append(reply.node);
    v.gradeReports.append(card);renderMath();
  }
}
function showSnapshot(v,document,label,restore){v.drawer.replaceChildren();v.drawer.hidden=false;v.drawer.append(el('h3','',label),button('关闭',()=>{v.drawer.hidden=true;}));v.drawer.append(el('pre','',document.prompt));for(const c of document.cells){v.drawer.append(el('small','',c.kind==='code'?languages[c.language]:kinds[c.kind]),el('pre','',c.source));if(c.kind==='code'&&['c','cpp','rustwasm'].includes(c.language))v.drawer.append(el('small','','标准输入 · stdin'),el('pre','',c.stdin||'（空）'));}if(restore)v.drawer.append(button('恢复为新版本',async()=>{try{await save(v);v.doc=clone(document);syncHeading(v);v.prompt.value=v.doc.prompt;dirty(v);await save(v);drawCells(v);mount(v);v.drawer.hidden=true;}catch(e){message(v,e.message,true);}}));v.drawer.scrollIntoView({block:'nearest',behavior:'smooth'});}
async function versions(v){try{await save(v);const rows=await api('notebooks/'+v.row.id+'/versions');v.drawer.replaceChildren(el('h3','','答案版本'),button('关闭',()=>{v.drawer.hidden=true;}));v.drawer.hidden=false;for(const r of rows)v.drawer.append(button('v'+r.revision+' · '+new Date(r.created*1000).toLocaleString()+' · '+r.reason,async()=>showSnapshot(v,await api('notebooks/'+v.row.id+'/versions/'+r.revision),'答案版本 v'+r.revision,true)));}catch(e){message(v,e.message,true);}}
function gradeControls(v){const active=(v.row.grades||[]).some(g=>['verifying','running'].includes(g.status));for(const b of v.gradeButtons||[])b.disabled=!!v.gradeSubmitting||active;if(v.quickGrade)v.quickGrade.textContent=v.gradeSubmitting?'提交中…':active?'批改中…':'请 AI 批改';}
async function grade(v){
  if(v.gradeSubmitting||(v.row.grades||[]).some(g=>['verifying','running'].includes(g.status)))return;
  v.gradeSubmitting=true;gradeControls(v);
  try{await save(v);const submitted=await api('notebooks/'+v.row.id+'/grade',{revision:v.row.revision,solution:v.fullSolution.checked,verify:v.verify.checked,question:v.gradeQuestion.value});v.companionGradeIds=v.companionGradeIds||new Set();if(submitted.id)v.companionGradeIds.add(submitted.id);window.BookCompanion?.trigger('exercise_submit','习题已提交给 AI 检查，尚未判定正确',v.row.id+'@'+v.row.revision);void window.BookAchievementNotifications?.refresh();message(v,'正在固定作答快照并准备批改…');schedule(v,400);await refresh(v);schedule(v,400);}
  catch(e){message(v,e.message,true);}
  finally{v.gradeSubmitting=false;gradeControls(v);}
}
async function kernelStates(v){try{v.kernels=await api('notebooks/'+v.row.id+'/kernels');}catch{v.kernels=Object.fromEntries(persistent.map(l=>[l,{state:'unavailable'}]));}for(const l of browserLanguages)v.kernels[l]=v.browserKernels?.[l]?.state()||{state:'absent',count:0};v.kernelInfo.textContent=Object.entries(v.kernels).map(([l,s])=>languages[l]+': '+(!available(l)?'未连接':({busy:'忙',idle:'空闲',absent:'可用 · 未启动',unavailable:'未连接'}[s.state]||s.state))+(s.count!==undefined?' ['+s.count+']':'')).join(' · ');for(const c of v.cells.values())stale(v,c);setBusy(v);}
function schedule(v,ms){clearTimeout(v.poll);if(!disposed&&v.node.isConnected)v.poll=setTimeout(()=>refresh(v).catch(e=>{message(v,e.message,true);schedule(v,6000);}),ms);}
async function refresh(v){const row=await api('notebooks/'+v.row.id+'/sync',{revision:v.row.revision,runs:Object.fromEntries(Object.entries(activeOutputs(v)).map(([cell,r])=>[cell,r.id+'@'+r.status+'@'+(r.version||0)])),grades:(v.row.grades||[]).map(g=>g.id+'@'+g.status).join('|')});
  if(row.revision>v.row.revision&&!v.saving){if(v.edit===v.saved){v.doc=row.document;syncHeading(v);v.prompt.value=v.doc.prompt;v.row.revision=row.revision;drawCells(v);mount(v);}else{v.conflict=true;v.reconcile.hidden=false;message(v,'另一页面已更新本工作台。当前草稿保留，请查看并处理冲突。',true);}}
  for(const grade of row.grades||[]){const old=(v.row.grades||[]).find(g=>g.id===grade.id);if(grade.status==='completed'&&old?.status!=='completed')void window.BookAchievementNotifications?.refresh();if((v.companionGradeIds?.has(grade.id)||(old&&old.status!=='completed'))&&grade.status==='completed'&&grade.feedback?.verdict==='correct')window.BookCompanion?.trigger('exercise_correct','AI 对整份作答的判定为正确',grade.id);}
  if(row.batch?.status==='finished'&&v.row.batch?.id===row.batch.id&&v.row.batch.status!=='finished')window.BookCompanion?.trigger('code','习题工作台的代码运行完成；不代表答案正确',row.batch.id);
  v.row.outputs={...activeOutputs(v),...row.outputs,...v.browserOutputs};if(row.grades!==null)v.row.grades=row.grades;v.row.batch=row.batch;v.row.shared=row.shared;for(const c of v.cells.values())drawOutput(v,c);drawGrades(v);setBusy(v);gradeControls(v);
  const busy=['queued','running'].includes(row.batch?.status)||(v.row.grades||[]).some(g=>['verifying','running'].includes(g.status));
  if(row.batch?.detail&&v.lastDetail!==row.batch.detail){v.lastDetail=row.batch.detail;message(v,row.batch.detail,row.batch.status==='error');}
  if((!busy&&v.wasBusy)||!v.lastKernelCheck||Date.now()-v.lastKernelCheck>30000){v.lastKernelCheck=Date.now();kernelStates(v);}v.wasBusy=busy;
  v.sharedList.textContent=(row.shared||[]).map(s=>s.name+' ← '+languages[s.language]).join('；')||'还没有共享数据';
  schedule(v,busy?800:12000);
}
function createView(row){
  const v={row,doc:clone(row.document),cells:new Map(),edit:0,saved:0,saving:null,selected:null,kernels:{},node:el('section','ba-notebook'),gradeKey:null};v.node.id='exercise-'+row.id;v.node.setAttribute('data-read-aloud','ignore');v.node.setAttribute('aria-label','习题工作台');views.set(row.id,v);
  const head=v.head=el('div','ba-nb-head');v.handle=button('⠿',()=>{});v.handle.title='拖动工作台到正文段落之间';
  v.heading=el('div','ba-nb-heading');v.heading.tabIndex=0;v.heading.setAttribute('role','button');v.heading.setAttribute('aria-controls',v.node.id+'-body');v.heading.title='点击标题栏收起或展开';
  const chevron=el('span','ba-nb-chevron','▾');chevron.setAttribute('aria-hidden','true');v.title=el('span','ba-nb-title');v.heading.append(chevron,el('span','ba-nb-badge','EXERCISE'),v.title);
  const toggle=()=>{if(v.dragging)return;v.doc.collapsed=!v.doc.collapsed;syncHeading(v);dirty(v);};
  head.onclick=e=>{if(e.defaultPrevented||e.target.closest('button,input,textarea,select,a,[contenteditable="true"]'))return;toggle();};
  v.heading.onkeydown=e=>{if(!e.isComposing&&!e.repeat&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&['Enter',' '].includes(e.key)){e.preventDefault();e.stopPropagation();toggle();}};
  const full=button('专注',()=>{v.node.classList.toggle('ba-nb-fullscreen');full.textContent=v.node.classList.contains('ba-nb-fullscreen')?'退出专注':'专注';});
  // Let the editor handle keys first, then stop them before mdBook's document handlers.
  // Do not prevent default typing, selection, clipboard operations or focus traversal.
  for(const type of ['keydown','keypress','keyup'])v.node.addEventListener(type,e=>{
    if(type==='keydown'&&e.key==='Escape'&&!e.defaultPrevented&&!e.isComposing&&e.keyCode!==229&&v.node.classList.contains('ba-nb-fullscreen')){e.preventDefault();full.click();}
    e.stopPropagation();
  });
  const remove=button('删除工作台',async()=>{
    if(!confirm('删除这个习题工作台及其中的所有单元格？书籍正文不会删除。'))return;
    remove.disabled=true;
    try{await save(v);await api('notebooks/'+row.id+'/delete',{revision:v.row.revision});v.cancelCellDrag?.();clearTimeout(v.poll);if(v.localBatch)v.localBatch.cancelled=true;for(const k of Object.values(v.browserKernels||{}))k.reset();for(const c of v.cells.values())c.editor?.destroy();v.node.remove();views.delete(row.id);}
    catch(e){v.doc.collapsed=false;syncHeading(v);message(v,e.message,true);remove.disabled=false;}
  },'ba-nb-delete');
  const actions=el('div','ba-nb-head-actions');actions.append(full,remove);
  if(window.BookAssistantHost)actions.prepend(button('在 VS Code 作答',async()=>{try{await save(v);window.BookAssistantHost.openNotebook(row.id);}catch(e){message(v,e.message,true);}}));
  head.append(v.handle,v.heading,actions);v.node.append(head);
  v.body=el('div','ba-nb-body');v.body.id=v.node.id+'-body';v.node.append(v.body);syncHeading(v);
  const problem=el('details','ba-nb-problem');problem.append(el('summary','','题目 / 要解决的问题'));v.prompt=field('习题题目',v.doc.prompt,value=>{v.doc.prompt=value;dirty(v);});v.prompt.maxLength=30000;v.prompt.rows=3;problem.append(v.prompt);v.body.append(problem);
  const toolbar=el('div','ba-nb-toolbar');v.runSelected=button('▶ 运行此格',()=>run(v));v.runAll=button('运行全部',()=>run(v,'all'));v.stop=button('■ 中断',()=>stop(v));v.undoButton=button('撤销删格',()=>{if(v.undo){v.doc.cells.splice(v.undo.at,0,v.undo.cell);v.undo=null;v.undoButton.hidden=true;dirty(v);drawCells(v);}});v.undoButton.hidden=true;
  toolbar.append(v.runSelected,v.runAll,v.stop,button('＋ 文本',()=>addCell(v,'text')),button('＋ 代码',()=>addCell(v,'code')),button('＋ 数学画板',()=>addCell(v,'jsxgraph')),v.undoButton,button('版本',()=>versions(v)));
  const settings=el('details','ba-nb-settings');settings.append(el('summary','','内核与数据'));
  v.kernel=select(Object.fromEntries(editable.map(l=>[l,languages[l]])),defaultCodeLanguage(),()=>{});v.kernel.setAttribute('aria-label','操作的语言内核');
  settings.append(v.kernel,button('重启此内核',()=>{if(confirm('清空 '+languages[v.kernel.value]+' 的变量和执行编号？代码与输出会保留。'))kernel(v,'restart');}),button('重启并运行全部',()=>restartAll(v)),button('关闭此内核',()=>kernel(v,'close')));
  settings.append(el('p','','内核按习题与语言隔离。默认闲置 60 分钟回收；本机内核在刷新后可恢复；浏览器内核在刷新或中断后清空变量，历史输出仍保留。Rust 使用 evcxr 顶层语句，可分格定义变量与函数。Rust / 原生 Wolfram 中断会关闭内核并清空变量；Python / Julia 优先保留内核。硬件实验每次独立运行。'));
  const shareName=el('input');shareName.placeholder='data.json / table.csv';shareName.setAttribute('aria-label','共享文件名');
  const exchange=async(action)=>{try{if(browserLanguages.includes(v.kernel.value))throw new Error('浏览器语言暂不接入跨语言文件交换；可复制 JSON 到单元格。');await save(v);const r=await api('notebooks/'+row.id+'/exchange',{action,language:v.kernel.value,name:shareName.value});message(v,(action==='publish'?'已发布到 NAS：':'已载入当前语言内核：')+r.path);await refresh(v);}catch(e){message(v,e.message,true);}};
  v.sharedList=el('small');settings.append(el('p','','跨语言交换：先在来源内核把数据写到 exchange/文件名，再发布；切换目标语言后载入同名文件。Wolfram 用 ReaderPublish["data.json", data] 和 ReaderLoad["data.json"]。支持 UTF-8 JSON、CSV、文本，单文件 1 MB。'),shareName,button('从此语言发布',()=>exchange('publish')),button('载入此语言',()=>exchange('load')),v.sharedList);
  v.body.append(toolbar,settings);v.kernelInfo=el('small','ba-nb-kernels','计算位置：本机 · 正在检查连接…');v.body.append(v.kernelInfo);
  v.status=el('div','ba-nb-status','已保存 · v'+row.revision);v.status.setAttribute('role','status');v.body.append(v.status);
  v.reconcile=el('div','ba-nb-reconcile');v.reconcile.hidden=true;v.reconcile.append(button('查看本机草稿',()=>showSnapshot(v,v.doc,'尚未合并的本机草稿',false)),button('载入服务器版本',async()=>{const latest=await api('notebooks/'+row.id);showSnapshot(v,latest.document,'服务器版本 v'+latest.revision,false);v.drawer.append(button('保留草稿并以此版本继续',()=>{try{localStorage.setItem(draftKey(v)+':conflict',JSON.stringify(v.doc));}catch{}v.conflict=false;v.row=latest;v.doc=clone(latest.document);v.edit=v.saved=0;syncHeading(v);v.prompt.value=v.doc.prompt;v.reconcile.hidden=true;v.drawer.hidden=true;drawCells(v);mount(v);message(v,'已载入服务器版本，冲突草稿保留在本机。');}));}));v.body.append(v.reconcile);
  v.drawer=el('div','ba-nb-drawer');v.drawer.hidden=true;v.cellHost=el('div','ba-nb-cells');v.body.append(v.drawer,v.cellHost);installCellSorting(v);
  const add=el('div','ba-nb-add');add.append(button('＋ 文本作答',()=>addCell(v,'text',v.doc.cells.at(-1)?.id)),button('＋ 代码求解',()=>addCell(v,'code',v.doc.cells.at(-1)?.id)),button('＋ 数学画板',()=>addCell(v,'jsxgraph',v.doc.cells.at(-1)?.id)));v.body.append(add);
  const grading=v.grading=el('details','ba-nb-grading'),gradeSummary=el('summary','ba-nb-grading-summary');
  v.quickGrade=button('请 AI 批改',event=>{event.preventDefault();event.stopPropagation();void grade(v);},'ba-nb-quick-grade');
  v.quickGrade.title='按当前批改选项保存并提交作答，无需展开';
  gradeSummary.append(el('span','ba-nb-grading-title','AI 批改与追问'),v.quickGrade);grading.append(gradeSummary);
  function check(label,checked){const wrap=el('label'),n=el('input');n.type='checkbox';n.checked=checked;wrap.append(n,document.createTextNode(label));grading.append(wrap);return n;}
  v.verify=check('用独立内核验证代码，不影响我的变量',true);v.fullSolution=check('这次提供完整解法',false);
  v.gradeQuestion=field('给助教的补充问题','',()=>{});v.gradeQuestion.maxLength=4000;v.gradeQuestion.placeholder='本次提交的补充要求。要回应已有评价，请在对应评价下选择“回复／质疑这次批改”。';v.gradeQuestion.rows=2;
  const submitGrade=button('提交快照，请 AI 批改',()=>grade(v));v.gradeButtons=[v.quickGrade,submitGrade];gradeControls(v);
  grading.append(v.gradeQuestion,submitGrade,el('small','','会保存提交时的完整答案。AI 的反馈附在单元格下方，建议修改须由你选择采用。'));v.gradeReports=el('div','ba-nb-grade-reports');v.body.append(grading,v.gradeReports);
  try{const draft=JSON.parse(localStorage.getItem(draftKey(v))||'null');if(draft&&JSON.stringify(draft.document)!==JSON.stringify(v.doc)){v.doc=draft.document;syncHeading(v);v.prompt.value=v.doc.prompt;v.edit=1;if(draft.revision!==row.revision){v.conflict=true;v.reconcile.hidden=false;message(v,'已恢复本机草稿，但 NAS 有更新，请先合并。',true);}else{message(v,'已恢复未保存草稿，正在同步…');v.saveTimer=setTimeout(()=>save(v).catch(e=>message(v,e.message,true)),1000);}}}catch{}
  mount(v);drawCells(v);capabilities?.refresh();kernelStates(v);schedule(v,3000);
  window.BookAssistantDiscussionDrag?.install({node:v.node,handle:v.handle,canMove:()=>!v.saving,targets:anchors.targets,onDragging:value=>{v.dragging=value;},onMove:async anchor=>{v.doc.anchor=anchor;dirty(v);await save(v);mount(v);return '习题工作台位置已保存';}});
  return v;
}
window.BookAssistantContextMenu.register('notebook',{pick:({target,x,y,text})=>target.closest('.ba-notebook,.ba-discussion')?null:{anchor:anchors.pick(x,y),text},run:async picked=>{
  const key=id();try{const row=await api('notebooks',{id:key,book:cfg.book,chapter:cfg.chapter,document:{title:'习题工作台',prompt:'正上方该题',anchor:picked.anchor,collapsed:false,cells:[{id:id(),kind:defaultTextFormat,language:'python',source:'',folded:false}]}});const v=createView(row);v.node.scrollIntoView({behavior:'smooth',block:'center'});v.cells.values().next().value.source.focus();}catch(e){window.alert(e.message);}
}});
document.addEventListener('book-assistant:code-capabilities',()=>{for(const v of views.values()){setBusy(v);kernelStates(v);}});
api('notebooks?'+new URLSearchParams({book:cfg.book,chapter:cfg.chapter})).then(rows=>rows.forEach(createView)).catch(()=>{});
window.addEventListener('pagehide',()=>{disposed=true;for(const v of views.values()){if(v.localBatch)v.localBatch.cancelled=true;for(const k of Object.values(v.browserKernels||{}))k.reset();clearTimeout(v.poll);clearTimeout(v.saveTimer);if(v.edit!==v.saved){persist(v);fetch('/_assist/notebooks/'+v.row.id,{method:'POST',headers:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:JSON.stringify({revision:v.row.revision,document:v.doc}),keepalive:true}).catch(()=>{});}}});
window.addEventListener('beforeunload',e=>{if([...views.values()].some(v=>v.edit!==v.saved)){e.preventDefault();e.returnValue='';}});
})();
