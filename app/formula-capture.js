/* Right-drag only while OCR is visible. Crops stay in memory; no screen sharing. */
(()=>{'use strict';
const api=window.BookAssistantFormulaOCR,panel=document.getElementById('ba-panel'),section=document.getElementById('ba-feature-ocr');
if(!api||!panel||!section)return;
const EXCLUDE='#ba-panel,#ba-read-menu,.ba-launch,nav,header,footer,.sidebar,#mdbook-sidebar,.menu-bar,#mdbook-menu-bar,button,input,textarea,select,[contenteditable],.monaco-editor,.cm-editor,video,audio';
const OMIT='#ba-panel,#ba-read-menu,.ba-launch,.ba-ocr-capture-box,.ba-achievement-notifications,.ba-welcome';
let gesture=null,box=null,loading=null,capturing=false,generation=0,suppressUntil=0,captureScroll=null;
const yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0));
const active=()=>!panel.hidden&&!section.hidden;
const point=e=>({x:Math.max(0,Math.min(innerWidth,e.clientX)),y:Math.max(0,Math.min(innerHeight,e.clientY))});
const rectangle=(a,b)=>({left:Math.min(a.x,b.x),top:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y)});
const intersects=(a,b)=>a.right>b.left&&a.left<b.left+b.width&&a.bottom>b.top&&a.top<b.top+b.height;
function normalizeColors(doc){
 // html2canvas 1.4 cannot parse CSS Color 4. Let the browser convert colors in
 // this small, private clone, including shadows/gradients and cloned pseudos.
 const canvas=doc.createElement('canvas');canvas.width=canvas.height=1;
 const ctx=canvas.getContext('2d',{willReadFrequently:true}),cache=new Map();
 const properties=['color','background-color','background-image','border-top-color','border-right-color','border-bottom-color','border-left-color','outline-color','text-decoration-color','box-shadow','text-shadow','fill','stroke'];
 const modern=/(?:color-mix|color|oklab|oklch|lab|lch)\(/g;
 function convert(value){
  let result='',position=0,match;modern.lastIndex=0;
  while((match=modern.exec(value))){
   let end=modern.lastIndex,depth=1;while(end<value.length&&depth){if(value[end]==='(')depth++;if(value[end]===')')depth--;end++;}
   const token=value.slice(match.index,end);let rgb=cache.get(token);
   if(!rgb){
    if(!doc.defaultView.CSS.supports('color',token))throw Error('页面颜色无法用于截图。');
    ctx.clearRect(0,0,1,1);ctx.fillStyle=token;ctx.fillRect(0,0,1,1);
    const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;rgb=`rgba(${r},${g},${b},${a/255})`;cache.set(token,rgb);
   }
   result+=value.slice(position,match.index)+rgb;position=end;modern.lastIndex=end;
  }
  return result+value.slice(position);
 }
 for(const node of doc.querySelectorAll('*')){
  const style=doc.defaultView.getComputedStyle(node);
  for(const name of properties){const value=style.getPropertyValue(name);if(/(?:color-mix|color|oklab|oklch|lab|lch)\(/.test(value))node.style.setProperty(name,convert(value),'important');}
 }
 canvas.width=canvas.height=0;
}
function loadRenderer(){
 if(window.html2canvas)return Promise.resolve(window.html2canvas);
 if(loading)return loading;
 loading=new Promise((resolve,reject)=>{
  const script=document.createElement('script');script.src='/_assist/assets/formula-ocr/html2canvas-1.4.1.min.js';script.async=true;
  const timeout=setTimeout(()=>finish(Error('截图组件加载超时，请重试。')),15000);
  function finish(error){clearTimeout(timeout);script.onload=script.onerror=null;if(error){script.remove();loading=null;reject(error);}else resolve(window.html2canvas);}
  script.onload=()=>finish(typeof window.html2canvas==='function'?null:Error('截图组件未正确加载。'));
  script.onerror=()=>finish(Error('截图组件加载失败，请检查书库连接。'));document.head.append(script);
 });
 return loading;
}
function removeBox(){box?.remove();box=null;document.documentElement.classList.remove('ba-ocr-selecting');}
function clearGesture(){const previous=gesture;gesture=null;removeBox();try{if(previous?.dragging&&document.documentElement.hasPointerCapture?.(previous.id))document.documentElement.releasePointerCapture(previous.id);}catch{}}
function cancel(message='框选已取消。'){
 const pending=!!gesture||capturing;if(gesture?.dragging)suppressUntil=performance.now()+700;
 clearGesture();generation++;if(capturing){capturing=false;api.cancelCapture(message);}else if(pending)api.status(message);
}
function draw(r){
 if(!box){box=document.createElement('div');box.className='ba-ocr-capture-box';box.setAttribute('data-html2canvas-ignore','true');box.setAttribute('data-read-aloud','ignore');box.setAttribute('aria-hidden','true');box.append(document.createElement('span'));document.body.append(box);}
 Object.assign(box.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
 box.firstChild.textContent=Math.round(r.width)+' × '+Math.round(r.height)+' · 松开识别 · Esc 取消';
 box.firstChild.style.top=r.top<30?'4px':'-28px';
}
function selectable(event){
 const target=event.target;if(!(target instanceof Element)||target.closest(EXCLUDE))return false;
 if(target.closest('main,article,.content,.page-wrapper'))return true;
 const main=document.querySelector('main,article,.content');if(!main)return false;
 const r=main.getBoundingClientRect();return event.clientX>=r.left-100&&event.clientX<=r.right+100&&event.clientY>=r.top-20&&event.clientY<=r.bottom+30;
}
async function capturePlan(r,valid){
 const main=document.querySelector('main,article,.content');if(!main)throw Error('未找到可截取的正文。');
 const pieces=[],keep=new Set([document.documentElement,document.head,document.body]);let visited=0,count=0;
 async function walk(node){
  if(!valid())throw new DOMException('已取消','AbortError');
  if(++visited%20===0)await yieldTask();
  if(visited>4000)throw Error('选区内容过于复杂，请缩小范围。');
  if(node.matches(OMIT)||node.matches('script,style,link,iframe,video,object,embed'))return;
  const rect=node.getBoundingClientRect();if(!intersects(rect,r))return;
  const style=getComputedStyle(node);if(style.visibility==='hidden'||style.display==='none')return;
  if(rect.height<=Math.max(r.height*2,300)&&rect.width<=innerWidth*2){
   const walker=document.createTreeWalker(node,NodeFilter.SHOW_ELEMENT);let size=1;
   while(size<=1600&&walker.nextNode())size++;
   if(size<=1600){
    count+=size;if(count>2600||pieces.length>=32)throw Error('框选内容过多，请分成较小区域。');
    pieces.push({node,rect,fontSize:style.fontSize});return;
   }
  }
  if(!node.children.length)throw Error('选区包含过大的内容块，请缩小范围或使用系统截图。');
  for(const child of node.children)await walk(child);
 }
 await walk(main);if(!pieces.length)throw Error('选区内没有可截取的正文。');
 const key='ba-crop-'+generation,attribute='data-ba-ocr-fragment';
 for(const [i,piece] of pieces.entries()){
  piece.previous=piece.node.getAttribute(attribute);piece.mark=key+'-'+i;piece.node.setAttribute(attribute,piece.mark);
  for(let parent=piece.node;parent;parent=parent.parentElement)keep.add(parent);
 }
 return {
  ignore(element){
   // Assistive MathML duplicates CHTML visually in DOM canvas renderers, which
   // do not implement the legacy CSS clip used to hide it from sighted users.
   if(element.matches(OMIT)||element.matches('script,noscript,mjx-assistive-mml,.MJX_Assistive_MathML'))return true;
   if(keep.has(element)||document.head.contains(element))return false;
   return !element.closest('['+attribute+'^="'+key+'-"]');
  },
  onclone(doc){
   if(!valid())throw new DOMException('已取消','AbortError');
   // Only selected blocks and their ancestor paths were cloned. Position each
   // block at its original viewport coordinates so removing siblings cannot
   // shift it. Rendering now scales with the crop, not the whole chapter.
   for(const piece of pieces){
    const clone=doc.querySelector('['+attribute+'="'+piece.mark+'"]');if(!clone)throw Error('截图内容未能复制，请重试。');
    for(let parent=clone.parentElement;parent;parent=parent.parentElement){
     for(const [name,value] of Object.entries({transform:'none',filter:'none',perspective:'none',contain:'none',overflow:'visible','content-visibility':'visible'}))parent.style.setProperty(name,value,'important');
    }
    const r=piece.rect;
    for(const [name,value] of Object.entries({position:'fixed',left:r.left+'px',top:r.top+'px',right:'auto',bottom:'auto',width:r.width+'px',height:r.height+'px','min-width':'0','max-width':'none',margin:'0','box-sizing':'border-box','font-size':piece.fontSize}))clone.style.setProperty(name,value,'important');
   }
  },
  cleanup(){for(const piece of pieces){if(piece.previous===null)piece.node.removeAttribute(attribute);else piece.node.setAttribute(attribute,piece.previous);}},
 };
}
async function capture(r){
 if(!active()||capturing||!api.beginCapture())return;
 capturing=true;captureScroll={x:scrollX,y:scrollY};const at=++generation;let canvas=null,plan=null,frame=null,timer=null;
 const valid=()=>at===generation&&capturing&&active();
 try{
  // Give the browser a chance to paint the removed selection before any work.
  await yieldTask();if(!valid())return;
  // Embedded documents/video cannot be faithfully read by a page's DOM renderer.
  for(const node of document.querySelectorAll('iframe,video,object,embed')){
   if(!node.closest(OMIT)&&intersects(node.getBoundingClientRect(),r))throw Error('框选区域包含嵌入页面或视频，请用系统截图后粘贴。');
  }
  for(const img of document.images){
   if(img.closest(OMIT)||!intersects(img.getBoundingClientRect(),r))continue;
   const url=new URL(img.currentSrc||img.src,location.href);
   if(!['data:','blob:'].includes(url.protocol)&&url.origin!==location.origin&&!img.crossOrigin)throw Error('这张跨站图片不能直接截取，请用系统截图后粘贴。');
   if(!img.complete||!img.naturalWidth)throw Error('区域内的图片还未加载完成，请稍后重新框选。');
  }
  const render=await loadRenderer();if(!valid())return;
  plan=await capturePlan(r,valid);if(!valid())return;
  const existingFrames=new Set(document.querySelectorAll('iframe.html2canvas-container'));
  const rendering=render(document.documentElement,{
   x:r.left,y:r.top,width:r.width,height:r.height,
   scrollX:0,scrollY:0,windowWidth:innerWidth,windowHeight:innerHeight,
   scale:Math.min(Math.max(1,devicePixelRatio||1),2400/Math.max(r.width,r.height)),
   backgroundColor:'#ffffff',logging:false,useCORS:true,allowTaint:false,imageTimeout:5000,removeContainer:true,
   ignoreElements:element=>plan.ignore(element),
   onclone:doc=>{frame=doc.defaultView?.frameElement;if(!valid()){frame?.remove();throw new DOMException('已取消','AbortError');}plan.onclone(doc);normalizeColors(doc);},
  });
  // Track the clone immediately: fonts/images can stall before onclone runs.
  frame||=[...document.querySelectorAll('iframe.html2canvas-container')].find(node=>!existingFrames.has(node));
  rendering.then(result=>{if(!valid())result.width=result.height=0;},()=>{});
  canvas=await Promise.race([rendering,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('区域截图超过 8 秒，请缩小选区后重试。')),8000);})]);
  clearTimeout(timer);if(!valid())return;
  const data=canvas.toDataURL('image/png');canvas.width=canvas.height=0;canvas=null;
  capturing=false;await api.recognizeCapture(data);
 }catch(error){if(at===generation){capturing=false;api.cancelCapture('截图未完成：'+(error.message||'无法读取页面图像。')+' 可使用系统截图后粘贴。');}}
 finally{clearTimeout(timer);plan?.cleanup();frame?.remove();if(canvas)canvas.width=canvas.height=0;if(at===generation&&capturing){capturing=false;api.cancelCapture('框选已取消。');}}
}
window.addEventListener('pointerdown',e=>{
 if(e.button!==2||e.shiftKey||!active()||!selectable(e)||api.isBusy()||capturing)return;
 clearGesture();gesture={id:e.pointerId,start:point(e),dragging:false,scroll:{x:scrollX,y:scrollY}};
},true);
window.addEventListener('pointermove',e=>{
 if(!gesture||gesture.id!==e.pointerId)return;
 if(!active()||!(e.buttons&2)){cancel();return;}
 const r=rectangle(gesture.start,point(e));
 if(!gesture.dragging&&Math.max(r.width,r.height)<6)return;
 if(!gesture.dragging){gesture.dragging=true;window.BookAssistantContextMenu?.close();document.documentElement.classList.add('ba-ocr-selecting');try{document.documentElement.setPointerCapture(e.pointerId);}catch{}}
 e.preventDefault();e.stopImmediatePropagation();draw(r);
},true);
window.addEventListener('pointerup',e=>{
 if(!gesture||gesture.id!==e.pointerId||e.button!==2)return;
 const r=rectangle(gesture.start,point(e)),dragged=gesture.dragging;clearGesture();
 if(!dragged)return;
 e.preventDefault();e.stopImmediatePropagation();suppressUntil=performance.now()+700;
 if(r.width<8||r.height<8){api.status('框选范围太小，请重新拖出一个矩形。');return;}
 void capture(r);
},true);
window.addEventListener('contextmenu',e=>{if(gesture?.dragging||capturing||performance.now()<suppressUntil){e.preventDefault();e.stopImmediatePropagation();}},true);
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&(gesture||capturing)){e.preventDefault();e.stopImmediatePropagation();cancel();}},true);
window.addEventListener('pointercancel',e=>{if(gesture?.id===e.pointerId)cancel();},true);
window.addEventListener('lostpointercapture',e=>{if(gesture?.id===e.pointerId)cancel();},true);
window.addEventListener('blur',()=>{if(gesture||capturing)cancel();});
window.addEventListener('resize',()=>{if(gesture||capturing)cancel();});
document.addEventListener('scroll',e=>{
 if(!gesture&&!capturing)return;
 // The renderer restores the same owner-window scroll position while cloning.
 // Ignore its no-op scroll notification, but cancel real viewport/nested scrolls.
 const origin=gesture?.scroll||captureScroll;
 if(e.target===document&&origin?.x===scrollX&&origin?.y===scrollY)return;
 cancel('页面已滚动，框选已取消。');
},true);
document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel();});
document.addEventListener('book-assistant:feature',()=>{if(!active())cancel();else void loadRenderer().catch(()=>{});});
new MutationObserver(()=>{if(!active()&&(gesture||capturing))cancel();}).observe(panel,{attributes:true,attributeFilter:['hidden']});
window.addEventListener('pagehide',()=>cancel());
if(active())void loadRenderer().catch(()=>{});
})();
