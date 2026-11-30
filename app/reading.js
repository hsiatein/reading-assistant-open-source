/* Book-level reading position and preferences; storage belongs to the assistant. */
(()=>{'use strict';
const config=document.getElementById('book-assistant-context'),main=document.querySelector('main');
if(!config||!main)return;
const cfg=JSON.parse(config.textContent),$=id=>document.getElementById('ba-'+id);
const prefsKey='book-assistant:reading:settings:v1',positionKey='book-assistant:reading:position:'+cfg.book,pendingKey=prefsKey+':pending';
const get=key=>{try{return JSON.parse(localStorage.getItem(key)||'null');}catch{return null;}};
const put=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value));}catch{}};
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x)),canonical=p=>p.endsWith('/')?p+'index.html':p;
const currentChapter=canonical(cfg.chapter),explicitHash=location.hash&&location.hash!=='#ba-resume';
const ignore='.ba-discussion,#ba-lesson,[data-read-aloud="ignore"],nav,aside';
const selector='h1,h2,h3,h4,h5,h6,p,pre,table,figure,li,blockquote,dt,dd';
let prefs=get(prefsKey)||{},position=get(positionKey),outline=null,ready=false,dirty=false,inflight=0;
let touched=false,fontEdited=!!get(pendingKey),timer=null,fontTimer=null,lastSnapshot=null,restoring=false;
let pendingFontAnchor=null,fontFrameQueued=false;
if(!position||position.book!==cfg.book||typeof position.chapter!=='string'||!Number.isFinite(position.observed_at))position=null;
const api=async(path,body,keepalive=false)=>{const r=await fetch('/_assist/reading/'+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:body===undefined?undefined:JSON.stringify(body),credentials:'same-origin',keepalive});const data=await r.json();if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'阅读记录暂时无法保存');return data;};
const text=n=>[...(n.textContent||'').replace(/\s+/g,' ').trim()].slice(0,180).join('');
function blocks(){return [...main.querySelectorAll(selector)].filter(n=>!n.closest(ignore)&&n.getBoundingClientRect().height>0&&!n.parentElement?.closest(selector)?.closest('main'));}
function snapshot(){
 const nodes=blocks();if(!nodes.length)return null;
 const line=Math.min(120,innerHeight*.2);let index=nodes.findIndex(n=>n.getBoundingClientRect().bottom>line);if(index<0)index=nodes.length-1;
 const node=nodes[index],r=node.getBoundingClientRect(),offset=clamp((line-r.top)/Math.max(1,r.height),0,1);
 const weights=nodes.map(n=>Math.max(40,(n.textContent||'').trim().length)),total=weights.reduce((a,b)=>a+b,0);
 let fraction=(weights.slice(0,index).reduce((a,b)=>a+b,0)+weights[index]*offset)/total;
 if(nodes[0].getBoundingClientRect().top>=line)fraction=0;
 else if(nodes.at(-1).getBoundingClientRect().bottom<=innerHeight-12)fraction=1;
 const heading=[...main.querySelectorAll('h1,h2,h3,h4')].filter(n=>!n.closest(ignore)&&n.getBoundingClientRect().top<=line).at(-1);
 return {book:cfg.book,chapter:currentChapter,title:(heading?.textContent||document.title).trim().slice(0,400),block_id:node.id||'',index,quote:text(node),offset,page_fraction:clamp(fraction,0,1),observed_at:Date.now()/1000};
}
function restore(saved){
 if(!saved||canonical(saved.chapter)!==currentChapter)return false;
 const nodes=blocks();let node=saved.block_id?document.getElementById(saved.block_id):null;
 if(!node||!main.contains(node)||node.closest(ignore))node=null;
 if(!node&&saved.quote)node=nodes.map((n,i)=>({n,i})).filter(x=>text(x.n)===saved.quote).sort((a,b)=>Math.abs(a.i-saved.index)-Math.abs(b.i-saved.index))[0]?.n;
 node=node||nodes[Math.min(saved.index||0,nodes.length-1)];if(!node)return false;
 restoring=true;node.scrollIntoView({block:'start',behavior:'instant'});
 window.scrollBy({top:node.getBoundingClientRect().height*clamp(saved.offset||0,0,1)-Math.min(120,innerHeight*.2),behavior:'instant'});
 setTimeout(()=>{restoring=false;},80);return true;
}
function fontValue(value,max){const n=Number(value);return value!==null&&value!==undefined&&Number.isInteger(n)&&n>=12&&n<=max?n:null;}
// Font reflow preserves what is actually on screen, including inline work areas.
// This transient DOM anchor is separate from history/progress, which only use book text.
function fontAnchor(){
 const line=Math.min(120,innerHeight*.2);let node=null,rect=null,distance=Infinity;
 for(const candidate of main.querySelectorAll(selector+',.ba-notebook,.ba-discussion,.ba-nb-editor,.ba-discussion-source')){
  const r=candidate.getBoundingClientRect();if(r.height<=0||r.bottom<=0||r.top>=innerHeight)continue;
  const gap=Math.abs(line-clamp(line,r.top,r.bottom));
  if(gap<distance||gap===distance&&node?.contains(candidate)){node=candidate;rect=r;distance=gap;}
 }
 if(!node)return null;const y=clamp(line,rect.top,rect.bottom);
 return {node,y,offset:(y-rect.top)/rect.height};
}
function preserveFontAnchor(){
 if(fontFrameQueued||!pendingFontAnchor)return;fontFrameQueued=true;
 requestAnimationFrame(()=>{
  fontFrameQueued=false;const anchor=pendingFontAnchor;pendingFontAnchor=null;
  if(!anchor?.node.isConnected)return;
  const r=anchor.node.getBoundingClientRect();if(r.height<=0)return;
  const delta=r.top+r.height*anchor.offset-anchor.y;
  if(Math.abs(delta)>.5)window.scrollBy({top:delta,behavior:'instant'});
 });
}
function applyFonts(value,preserve=false){
 prefs={font_size:fontValue(value.font_size,32),assistant_font_size:fontValue(value.assistant_font_size,28),search_engine:['google','bing','baidu','duckduckgo'].includes(value.search_engine)?value.search_engine:'google',formula_order:['typst','latex'].includes(value.formula_order)?value.formula_order:null};
 const size=prefs.font_size,reply=prefs.assistant_font_size;
 const css=(size?`main{font-size:${size}px!important}main :is(p,li,blockquote,td,th,dt,dd):not(:is(.ba-discussion *,[data-read-aloud="ignore"] *)){font-size:inherit!important}`:'')+
   (reply?`.ba-message-body,.ba-discussion-content,.ba-lecture-script{font-size:${reply}px!important}`:'');
 let style=document.getElementById('ba-reading-font-style');const changed=(style?.textContent||'')!==css;
 if(changed&&preserve&&!pendingFontAnchor)pendingFontAnchor=fontAnchor();
 if(!style){style=document.createElement('style');style.id='ba-reading-font-style';document.head.append(style);}
 if(changed)style.textContent=css;
 for(const [name,key,max]of [['font-size','font_size',32],['reply-size','assistant_font_size',28]]){
  if($(name))$(name).value=prefs[key]||clamp(parseFloat(getComputedStyle(key==='font_size'?main:$('panel')).fontSize)|| (key==='font_size'?18:14),12,max);
  if($(name+'-value'))$(name+'-value').textContent=prefs[key]?prefs[key]+' px':'原始字号';
 }
 put(prefsKey,prefs);if(changed)preserveFontAnchor();
 document.dispatchEvent(new CustomEvent('book-assistant:reading-settings',{detail:{...prefs}}));
}
function decorate(data){const info=outline||{};return {...data,book_title:cfg.bookTitle,...info,percent:info.outline_complete&&info.chapter_count?Math.round(1000*(info.chapter_index+data.page_fraction)/info.chapter_count)/10:null};}
function progressLabel(p){return p?.percent!=null?'全书位置约 '+p.percent.toFixed(1)+'%':'本章位置 '+Math.round((p?.page_fraction||0)*100)+'%';}
function historyUrl(p){return '/b/'+encodeURIComponent(p.book)+'/'+canonical(p.chapter).split('/').map(encodeURIComponent).join('/')+'#ba-resume';}
function showCurrent(){const p=position;if(!$('reading-current'))return;$('reading-current').textContent=p?`${p.title||p.chapter} · ${progressLabel(p)}`:'尚无阅读记录';$('reading-progress').value=p?.percent??((p?.page_fraction||0)*100);$('reading-resume').hidden=!p;if(p)$('reading-resume').href=historyUrl(p);}
function capture(){
 if(!ready||restoring||document.visibilityState==='hidden')return;
 const data=snapshot();if(!data)return;lastSnapshot=data;position=decorate(data);put(positionKey,position);dirty=true;showCurrent();
 clearTimeout(timer);timer=setTimeout(()=>flush(),1000);
}
async function flush(keepalive=false){
 if(!dirty||!lastSnapshot||(inflight&&!keepalive))return;const data=lastSnapshot;dirty=false;inflight++;
 try{const saved=await api('position',data,keepalive);if(!position||saved.observed_at>=position.observed_at){position=saved;put(positionKey,position);showCurrent();}if($('reading-save-status'))$('reading-save-status').textContent='阅读位置已保存到 NAS。';}
 catch{dirty=true;if($('reading-save-status'))$('reading-save-status').textContent='暂存于此浏览器，连接恢复后自动同步。';}
 finally{inflight--;if(dirty&&lastSnapshot!==data&&!keepalive){clearTimeout(timer);timer=setTimeout(()=>flush(),1000);}}
}
async function history(){
 const list=$('reading-history-list');if(!list)return;
 try{const rows=await api('history');list.replaceChildren();if(!rows.length){list.textContent='开始阅读后，这里会显示每本书最后读到的位置。';return;}
  for(const row of rows){const li=document.createElement('li'),a=document.createElement('a'),title=document.createElement('strong'),detail=document.createElement('span'),date=document.createElement('small');
   title.textContent=row.book_title;detail.textContent=(row.title||row.chapter)+' · '+progressLabel(row);date.textContent=new Date(row.observed_at*1000).toLocaleString();a.href=historyUrl(row);a.append(title,detail,date);li.append(a);list.append(li);}
 }catch{list.textContent='阅读历史暂时无法加载；本页位置仍保存在浏览器。';}
}
let settingsSending=false,settingsVersion=fontEdited?1:0,settingsSaved=0;
async function saveFonts(){
 if(settingsSending)return;settingsSending=true;
 try{while(settingsSaved<settingsVersion){const version=settingsVersion,body={...prefs};await api('settings',body);settingsSaved=version;}put(pendingKey,false);if($('settings-status'))$('settings-status').textContent='字号已保存，所有书籍和浏览器共用。';}
 catch{if($('settings-status'))$('settings-status').textContent='字号已保存在此浏览器，NAS 暂时无法同步。';}
 finally{settingsSending=false;}
}
for(const [id,key]of [['font-size','font_size'],['reply-size','assistant_font_size']])if($(id))$(id).oninput=()=>{fontEdited=true;applyFonts({...prefs,[key]:Number($(id).value)},true);settingsVersion++;put(pendingKey,true);clearTimeout(fontTimer);fontTimer=setTimeout(saveFonts,350);};
if($('font-reset'))$('font-reset').onclick=()=>{fontEdited=true;applyFonts({...prefs,font_size:null,assistant_font_size:null},true);settingsVersion++;put(pendingKey,true);saveFonts();};
if($('reading-history-refresh'))$('reading-history-refresh').onclick=history;
document.addEventListener('book-assistant:feature',e=>{if(e.detail.feature==='history'&&e.detail.open){showCurrent();history();}});
function interaction(e){pendingFontAnchor=null;if(e.target?.closest?.('#ba-panel,.ba-launch,nav'))return;touched=true;if(e.target?.closest?.('.ba-discussion,.ba-notebook'))return;if(ready)capture();}
for(const event of ['wheel','pointerdown','keydown'])document.addEventListener(event,interaction,{passive:true});
document.addEventListener('scroll',e=>{if(e.target!==document&&e.target!==document.documentElement&&e.target!==document.body&&!e.target?.contains?.(main))return;capture();},{capture:true,passive:true});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flush(true);});
window.addEventListener('pagehide',()=>flush(true));
window.addEventListener('pageshow',e=>{if(e.persisted)setTimeout(capture,1200);});
window.addEventListener('online',()=>{flush();if(settingsSaved<settingsVersion)saveFonts();});
setInterval(()=>{if(document.visibilityState!=='hidden'){flush();if(settingsSaved<settingsVersion)saveFonts();}},15000);
addEventListener('storage',e=>{if(e.key===prefsKey){fontEdited=!!get(pendingKey);applyFonts(get(prefsKey)||{},true);}});
addEventListener('focus',()=>{if(!get(pendingKey))void api('settings').then(value=>{if(!get(pendingKey))applyFonts(value,true);}).catch(()=>{});});
applyFonts(prefs);showCurrent();
(async()=>{
 try{const state=await api('state?'+new URLSearchParams({book:cfg.book,chapter:cfg.chapter}));outline=state.outline;
  if(!fontEdited)applyFonts(state.settings,touched);
  if(state.position&&(!position||state.position.observed_at>=position.observed_at))position=state.position;
 }catch{if($('reading-save-status'))$('reading-save-status').textContent='NAS 暂时无法连接，使用浏览器中的记录。';}
 if(!explicitHash&&!touched&&position&&canonical(position.chapter)===currentChapter){
  const saved=position;restore(saved);for(const delay of [250,1000])setTimeout(()=>{if(!touched)restore(saved);},delay);
  if(location.hash==='#ba-resume')window.history.replaceState(null,'',location.pathname+location.search);
 }
 ready=true;showCurrent();if(fontEdited)saveFonts();setTimeout(()=>{if(document.visibilityState!=='hidden')capture();},1800);
})();
})();
