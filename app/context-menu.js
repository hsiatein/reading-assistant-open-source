/* One context menu owns all book-area right clicks; features provide actions. */
(()=>{'use strict';
const providers=new Map();let closeMenu=()=>{};
window.BookAssistantContextMenu={register(name,provider){providers.set(name,provider);},close(){closeMenu();}};
function init(){
  const main=document.querySelector('main'),$=id=>document.getElementById('ba-read-'+id),menu=$('menu');
  if(!main||!menu||menu.dataset.ready)return;
  menu.dataset.ready='1';
  const preview=$('menu-preview'),status=$('menu-status'),read=$('here'),copy=$('copy'),search=$('search'),note=$('comment'),exercise=$('exercise');
  const EXCLUDE='#ba-panel,#ba-comment-card,#ba-comment-layer,#ba-comment-placement,#ba-read-menu,.ba-launch,nav,header,footer,.sidebar,#mdbook-sidebar,.menu-bar,#mdbook-menu-bar,button,input,textarea,select,[contenteditable],video,audio';
  let picked=null,readPoint=null,noteAnchor=null,exerciseAnchor=null,token=0,previousFocus=null;
  const prefsKey='book-assistant:reading:settings:v1',engines={
    google:{name:'Google',url:'https://www.google.com/search',param:'q'},
    bing:{name:'必应',url:'https://www.bing.com/search',param:'q'},
    baidu:{name:'百度',url:'https://www.baidu.com/s',param:'wd'},
    duckduckgo:{name:'DuckDuckGo',url:'https://duckduckgo.com/',param:'q'},
  };
  let engine=engines.google;
  function updateSearch(){
    const label=search.querySelector('span');if(label)label.textContent=engine.name+' ↗';
    search.title=picked?'在 '+engine.name+' 搜索选中文字（新标签页）':'请先选中文字';
    if(picked)search.href=engine.url+'?'+new URLSearchParams({[engine.param]:picked.text});else search.removeAttribute('href');
  }
  function applySearch(data){engine=Object.hasOwn(engines,data?.search_engine)?engines[data.search_engine]:engines.google;updateSearch();}
  function loadSearch(){try{applySearch(JSON.parse(localStorage.getItem(prefsKey)||'null'));}catch{applySearch(null);}}
  loadSearch();
  document.addEventListener('book-assistant:reading-settings',e=>applySearch(e.detail));
  window.addEventListener('storage',e=>{if(e.key===prefsKey||e.key===null)loadSearch();});
  const enabled=el=>!el.disabled&&el.getAttribute('aria-disabled')!=='true';
  function hide(focus=false){menu.hidden=true;token++;if(focus)previousFocus?.focus?.({preventScroll:true});}
  closeMenu=hide;
  function selection(){
    const selected=getSelection();if(!selected?.rangeCount||selected.isCollapsed)return null;
    const range=selected.getRangeAt(0);
    if(!main.contains(range.startContainer)||!main.contains(range.endContainer))return null;
    const text=window.BookAssistantMath?.selectedText(Infinity)||selected.toString().trim();
    return text?{text,range:range.cloneRange()}:null;
  }
  function restoreSelection(){
    if(!picked?.range)return;
    const selected=getSelection();selected.removeAllRanges();selected.addRange(picked.range.cloneRange());
  }
  function inBook(event){
    const target=event.target;if(!target?.closest||target.closest(EXCLUDE))return false;
    if(main.contains(target))return true;
    const r=main.getBoundingClientRect();
    return event.clientY>=r.top-20&&event.clientY<=r.bottom+30&&event.clientX>=r.left-100&&event.clientX<=r.right+100;
  }
  async function copyText(text){
    try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);return true;}}catch{}
    const selected=getSelection(),ranges=[];
    for(let i=0;i<(selected?.rangeCount||0);i++)ranges.push(selected.getRangeAt(i).cloneRange());
    const focused=document.activeElement,field=document.createElement('textarea');
    field.value=text;field.readOnly=true;field.setAttribute('aria-hidden','true');field.setAttribute('data-read-aloud','ignore');
    field.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';document.body.append(field);
    try{field.focus({preventScroll:true});field.select();return document.execCommand('copy');}
    catch{return false;}
    finally{field.remove();focused?.focus({preventScroll:true});if(selected){selected.removeAllRanges();for(const range of ranges)selected.addRange(range);}}
  }
  read.onclick=()=>{if(read.disabled||!readPoint)return;const point=readPoint;hide();providers.get('read')?.run(point);};
  note.onclick=()=>{if(note.disabled||!noteAnchor)return;const anchor=noteAnchor;hide();providers.get('comment')?.run(anchor);};
  if(exercise)exercise.onclick=()=>{if(exercise.disabled||!exerciseAnchor)return;const anchor=exerciseAnchor;hide();providers.get('notebook')?.run(anchor);};
  copy.onclick=async()=>{
    if(copy.disabled||!picked?.text)return;
    const text=picked.text,id=token;copy.disabled=true;
    const copied=await copyText(text);if(id!==token||menu.hidden)return;
    copy.disabled=false;status.textContent=copied?'已复制':'复制未成功，请按 Ctrl / ⌘ + C。';
    if(copied)hide();
  };
  const guardSearch=e=>{if(!enabled(search)){e.preventDefault();e.stopPropagation();}};
  search.addEventListener('click',guardSearch);search.addEventListener('auxclick',guardSearch);
  menu.addEventListener('pointerdown',e=>{if(!e.target.closest('a'))e.preventDefault();});
  menu.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(e.key==='Escape'){e.preventDefault();hide(true);return;}
    if(e.key==='Tab'){hide();return;}
    if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
    e.preventDefault();
    const items=[...menu.querySelectorAll('[role=menuitem]')].filter(enabled);if(!items.length)return;
    const at=items.indexOf(document.activeElement);
    const next=e.key==='Home'?0:e.key==='End'?items.length-1:(at+(e.key==='ArrowDown'?1:items.length-1))%items.length;
    items[next].focus({preventScroll:true});restoreSelection();
  });
  document.addEventListener('contextmenu',e=>{
    if(e.defaultPrevented||e.shiftKey||!inBook(e)){hide();return;}
    const selected=selection();
    let x=e.clientX,y=e.clientY;
    // Keyboard context-menu events can lack pointer coordinates.
    if(x===0&&y===0){const r=selected?.range.getBoundingClientRect?.()||e.target.getBoundingClientRect();x=r.left+8;y=r.top+8;}
    const context={target:e.target,x,y,range:selected?.range||null};
    readPoint=providers.get('read')?.pick(context)||null;
    noteAnchor=providers.get('comment')?.pick(context)||null;
    exerciseAnchor=providers.get('notebook')?.pick({...context,text:selected?.text||''})||null;
    if(exercise)exercise.disabled=!exerciseAnchor;
    e.preventDefault();e.stopPropagation();token++;
    previousFocus=menu.contains(document.activeElement)?previousFocus:document.activeElement;
    picked=selected;
    read.disabled=!readPoint;copy.disabled=!selected;note.disabled=!noteAnchor;
    search.setAttribute('aria-disabled',String(!selected));search.tabIndex=selected?0:-1;
    updateSearch();
    copy.title=selected?'':'请先选中文字';
    read.title=readPoint?'':'请在可朗读的正文上右键，或先选中文字';
    status.textContent='';
    const text=selected?.text||readPoint?.preview;
    preview.textContent=text?'“'+text.slice(0,70)+(text.length>70?'…':'')+'”':'页面此处';
    menu.hidden=false;
    menu.style.left=Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))+'px';
    menu.style.top=Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))+'px';
    [...menu.querySelectorAll('[role=menuitem]')].find(enabled)?.focus({preventScroll:true});restoreSelection();
  },true);
  document.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))hide();});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!menu.hidden){e.preventDefault();e.stopPropagation();hide(true);}},true);
  document.addEventListener('scroll',()=>hide(),{capture:true,passive:true});
  window.addEventListener('resize',()=>hide());window.addEventListener('pagehide',()=>hide());
  document.addEventListener('book-assistant:feature',()=>hide());
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
