/* Text notes belong to the reader's chapter, not to an AI conversation. */
(()=>{'use strict';
const main=document.querySelector('main'),cfgNode=document.getElementById('book-assistant-context');
if(!main||!cfgNode||!document.getElementById('ba-comment-card'))return;
const cfg=JSON.parse(cfgNode.textContent),$=id=>document.getElementById('ba-comment-'+id),listEl=document.getElementById('ba-comments-list'),listStatus=document.getElementById('ba-comments-status');
const card=$('card'),text=$('text'),layer=$('layer'),draftKey='book-assistant:comment:draft:'+cfg.book+':'+cfg.chapter;
const EXCLUDE='#ba-panel,#ba-comment-card,#ba-comment-layer,#ba-comment-placement,#ba-read-menu,.ba-launch,nav,header,footer,.sidebar,#mdbook-sidebar,.menu-bar,#mdbook-menu-bar,a,button,input,textarea,select,[contenteditable],pre,code,img,video,audio,mjx-container,math,.MathJax';
const BLOCKS='h1,h2,h3,h4,h5,h6,p,pre,table,figure,li,blockquote,dt,dd';
let notes=[],deletedNotes=[],active=null,ready=false,busy=false,placement=false,connecting=null,frame=0,cardPoint=null,disposed=false;
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const quote=el=>Array.from((el.textContent||'').replace(/\s+/g,' ').trim()).slice(0,180).join('');
const candidates=()=>Array.from(main.querySelectorAll(BLOCKS)).filter(el=>el.getClientRects().length&&el.getBoundingClientRect().height>0);
const dirty=()=>active&&!active.deleted&&text.value!==(active.text||'');
const status=s=>$('status').textContent=s;
function id(){const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');}
function anchorAt(x,y){
  const blocks=candidates(),m=main.getBoundingClientRect();let best=null,bestScore=Infinity,index=0;
  blocks.forEach((el,i)=>{const r=el.getBoundingClientRect(),distance=y<r.top?r.top-y:y>r.bottom?y-r.bottom:0;const score=distance*100000+r.height;if(score<bestScore){best=el;bestScore=score;index=i;}});
  const r=best?.getBoundingClientRect()||m,edge=y<r.top?'before':y>r.bottom?'after':'inside';
  return {version:1,block_id:best?.id||'',index,quote:best?quote(best):'',edge,dy:clamp(edge==='after'?y-r.bottom:y-r.top,-1000,1000),ratio:clamp((y-r.top)/Math.max(1,r.height),0,1),x:clamp((x-m.left)/Math.max(1,m.width),-1,2),fallback_y:clamp((y-m.top)/Math.max(1,m.height),0,1)};
}
function pointFor(anchor,blocks=candidates(),m=main.getBoundingClientRect()){
  let target=anchor.block_id?document.getElementById(anchor.block_id):null;
  if(!target||!main.contains(target)||!target.getClientRects().length)target=null;
  if(!target&&anchor.quote){const matches=blocks.map((el,i)=>({el,i})).filter(v=>quote(v.el)===anchor.quote);matches.sort((a,b)=>Math.abs(a.i-anchor.index)-Math.abs(b.i-anchor.index));target=matches[0]?.el;}
  target=target||blocks[anchor.index];const r=target?.getBoundingClientRect();
  const y=r?(anchor.edge==='before'?r.top+anchor.dy:anchor.edge==='after'?r.bottom+anchor.dy:r.top+r.height*anchor.ratio):m.top+m.height*anchor.fallback_y;
  return {x:clamp(m.left+m.width*anchor.x,18,innerWidth-18),y:y};
}
function bookPoint(event){
  if(event.target.closest?.(EXCLUDE))return false;
  const r=main.getBoundingClientRect();if(event.clientY<r.top-20||event.clientY>r.bottom+30)return false;
  if(!main.contains(event.target)&&!event.target.closest?.('.content,.page-wrapper,#page-wrapper,#mdbook-body-container')&&(event.clientX<r.left-100||event.clientX>r.right+100))return false;
  return true;
}
async function api(path,body){
  const response=await fetch('/_assist/'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',headers:body===undefined?{}:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json();if(!response.ok){throw new Error(typeof data.detail==='string'?data.detail:'便签请求失败，请重试。');}return data;
}
function persistDraft(){try{if(active&&!active.deleted&&(!active.revision||dirty()))localStorage.setItem(draftKey,JSON.stringify({note:active,text:text.value}));else localStorage.removeItem(draftKey);}catch{}}
function placeCard(point){
  cardPoint=point||cardPoint||{x:innerWidth/2,y:innerHeight/3};
  const width=Math.min(350,innerWidth-24);card.style.width=width+'px';
  card.style.left=clamp(cardPoint.x+14,12,Math.max(12,innerWidth-width-12))+'px';
  card.style.top=clamp(cardPoint.y+12,12,Math.max(12,innerHeight-card.offsetHeight-12))+'px';
}
function controls(){
  const deleted=!!active?.deleted;text.readOnly=busy||deleted;$('save').disabled=busy;$('cancel').disabled=busy;
  $('save').hidden=deleted;$('delete').hidden=!active?.revision||deleted;$('restore').hidden=!deleted;
  $('delete').disabled=busy;$('restore').disabled=busy;
}
function open(note,locate=false){
  if(busy)return;
  if(dirty()&&active?.id!==note.id){card.hidden=false;status('当前便签尚未保存，请先保存或取消修改。');placeCard(pointFor(active.anchor));text.focus();return;}
  if(active?.id!==note.id||!dirty()){active=JSON.parse(JSON.stringify(note));text.value=note.text||'';}
  if(locate){document.dispatchEvent(new CustomEvent('book-assistant:close'));const point=pointFor(note.anchor);window.scrollBy({top:point.y-innerHeight*.35,behavior:'instant'});}
  card.hidden=false;$('title').textContent=note.deleted?'已删除便签':note.revision?'编辑便签':'新便签';
  $('location').textContent=note.anchor.quote?'附近：'+note.anchor.quote.slice(0,90):'本章空白位置';
  status(note.deleted?'便签在回收站中，可以恢复。':note.revision?'已保存到 服务器 · Ctrl / ⌘ + Enter 保存修改':'文字便签 · 保存后会在此处留下标记');
  controls();drawPins();placeCard(pointFor(note.anchor));text.focus({preventScroll:true});persistDraft();connect();
}
function create(anchor){if(dirty()){open(active);status('当前便签尚未保存，请先保存或取消修改。');return;}open({id:id(),book:cfg.book,chapter:cfg.chapter,text:'',anchor,revision:null,deleted:false});}
function createAt(x,y){create(anchorAt(x,y));}
window.BookAssistantContextMenu?.register('comment',{pick:context=>anchorAt(context.x,context.y),run:create});
function drawPins(){
  layer.replaceChildren();const rows=notes.slice(),blocks=candidates(),bounds=main.getBoundingClientRect();if(active&&!active.deleted&&!rows.some(n=>n.id===active.id))rows.push(active);
  for(const [i,n] of rows.entries()){const point=pointFor(n.anchor,blocks,bounds),pin=document.createElement('button');pin.type='button';pin.className='ba-comment-pin'+(active?.id===n.id?' is-active':'');pin.dataset.commentId=n.id;pin.textContent=n.revision?String(i+1):'+';pin.setAttribute('aria-label',(n.revision?'便签 '+(i+1):'未保存便签')+'：'+(n.text||'新想法').slice(0,70));pin.title=n.text||'新便签';pin.style.left=(point.x+scrollX)+'px';pin.style.top=(point.y+scrollY)+'px';pin.onclick=()=>open(n);layer.append(pin);}
}
function renderList(){
  listEl.replaceChildren();const rows=document.getElementById('ba-comments-deleted').checked?deletedNotes:notes;
  if(active&&!active.deleted&&(!active.revision||dirty())){const draft=document.createElement('button');draft.type='button';draft.textContent='继续未保存的便签';draft.onclick=()=>open(active,true);listEl.append(draft);}
  for(const n of rows){const b=document.createElement('button');b.type='button';b.className='ba-comments-item';const content=document.createElement('span'),where=document.createElement('small');content.textContent=n.text;where.textContent=(n.deleted?'已删除 · ':'' )+(n.anchor.quote.slice(0,80)||'本章空白位置');b.append(content,where);b.onclick=()=>open(n,true);listEl.append(b);}
  listStatus.textContent=!ready?'便签服务暂时不可用，请刷新列表重试。':rows.length?`本章 ${rows.length} 条${document.getElementById('ba-comments-deleted').checked?'已删除':''}便签`:'本章还没有便签。';
}
async function connect(force=false){
  if(disposed)return;
  if(connecting){await connecting;if(force!==true||disposed)return;}
  connecting=(async()=>{try{const service=await api('comments/status');if(disposed)return;ready=service.ready;if(ready){const query=new URLSearchParams({book:cfg.book,chapter:cfg.chapter});const rows=await Promise.all([api('comments?'+query),api('comments?'+query+'&deleted=true')]);if(disposed)return;[notes,deletedNotes]=rows;}else{notes=[];deletedNotes=[];}controls();drawPins();renderList();}catch(e){if(disposed)return;listStatus.textContent=e.message;if(!card.hidden)status(e.message);}})();
  const pending=connecting;try{await pending;}finally{if(connecting===pending)connecting=null;}
}
text.addEventListener('input',()=>{persistDraft();renderList();status('尚未保存');});
$('close').onclick=()=>{if(busy)return;persistDraft();card.hidden=true;renderList();};
$('cancel').onclick=()=>{if(busy)return;const saved=notes.concat(deletedNotes).find(n=>n.id===active?.id);if(saved){active=null;open(saved);}else{active=null;text.value='';card.hidden=true;drawPins();}persistDraft();renderList();};
$('form').onsubmit=async event=>{
  event.preventDefault();if(busy||!active||active.deleted)return;if(!text.value.trim()){status('请输入便签内容。');text.focus();return;}
  busy=true;controls();status('正在保存…');
  try{const saved=await api('comments/'+active.id,{book:cfg.book,chapter:cfg.chapter,text:text.value,anchor:active.anchor,revision:active.revision});active=saved;text.value=saved.text;persistDraft();await connect(true);$('title').textContent='编辑便签';status('已保存到 服务器');}
  catch(e){status(e.message);persistDraft();}finally{busy=false;controls();}
};
async function setDeleted(deleted){if(busy||!active?.revision)return;if(dirty()){status('请先保存或取消修改，再移入回收站。');return;}busy=true;controls();try{active=await api('comments/'+active.id+'/state',{revision:active.revision,deleted});persistDraft();await connect(true);$('title').textContent=deleted?'已删除便签':'编辑便签';status(deleted?'已移入回收站，可以恢复。':'便签已恢复。');}catch(e){status(e.message);}finally{busy=false;controls();}}
$('delete').onclick=()=>setDeleted(true);$('restore').onclick=()=>setDeleted(false);
card.addEventListener('keydown',e=>{if(e.key==='Escape'){$('close').click();e.preventDefault();}if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();$('form').requestSubmit();}e.stopPropagation();});
function stopPlacement(){placement=false;$('placement').hidden=true;}
document.getElementById('ba-comments-new').onclick=()=>{if(dirty()){open(active,true);return;}document.dispatchEvent(new CustomEvent('book-assistant:close'));placement=true;$('placement').hidden=false;card.hidden=true;};
$('placement-cancel').onclick=stopPlacement;
document.addEventListener('click',event=>{if(!placement||!bookPoint(event))return;event.preventDefault();event.stopPropagation();stopPlacement();createAt(event.clientX,event.clientY);},true);
document.addEventListener('keydown',e=>{if(placement&&e.key==='Escape')stopPlacement();});
document.getElementById('ba-comments-refresh').onclick=connect;document.getElementById('ba-comments-deleted').onchange=renderList;
document.addEventListener('book-assistant:feature',e=>{if(e.detail.open){card.hidden=true;stopPlacement();}if(e.detail.feature==='comments'&&e.detail.open)connect();schedule();});
function schedule(){if(frame||disposed)return;frame=requestAnimationFrame(()=>{frame=0;if(!disposed)drawPins();});}
window.addEventListener('resize',()=>{schedule();if(!card.hidden)placeCard();});document.addEventListener('scroll',schedule,{passive:true,capture:true});
if(window.ResizeObserver)new ResizeObserver(schedule).observe(main);
new MutationObserver(schedule).observe(main,{subtree:true,childList:true,characterData:true});
window.addEventListener('pagehide',()=>{persistDraft();disposed=true;if(frame)cancelAnimationFrame(frame);frame=0;});
window.addEventListener('pageshow',e=>{if(e.persisted){disposed=false;connect();schedule();}});
try{const draft=JSON.parse(localStorage.getItem(draftKey));if(draft?.note?.anchor&&typeof draft.text==='string'){active=draft.note;text.value=draft.text;}}catch{}
connect();
})();
