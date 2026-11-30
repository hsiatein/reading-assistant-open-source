(()=>{'use strict';
const cfgNode=document.getElementById('book-assistant-context'),panel=document.getElementById('ba-feature-lecture');if(!cfgNode||!panel)return;
const cfg=JSON.parse(cfgNode.textContent),$=name=>document.getElementById('ba-lecture-'+name),scope=$('section'),script=$('script');
let sections=null,current=null,history=[],source=null,job=null,busy=false,loading=false,requestNumber=0,disposed=false;
const prefsKey='book-assistant:lecture:prefs';let prefs={};try{prefs=JSON.parse(localStorage.getItem(prefsKey))||JSON.parse(localStorage.getItem('mathbook-read-aloud:prefs:v1'))||{};}catch{}
$('engine').value=prefs.engine==='browser'||cfg.speechConfigured===false?'browser':'sovits';if([...$('rate').options].some(o=>o.value===String(prefs.rate)))$('rate').value=String(prefs.rate);
async function api(path,body){const r=await fetch('/_assist/'+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'请求未完成，请重试。');return data;}
const params=()=>new URLSearchParams({book:cfg.book,chapter:cfg.chapter,section:scope.value});
function controls(){const generating=busy||!!job,playable=current?.status==='completed';$('generate').disabled=!sections||generating;$('regenerate').hidden=!current;$('regenerate').disabled=generating;$('cancel').hidden=!job;$('history').disabled=busy;$('section').disabled=busy;$('here').disabled=busy;$('focus').disabled=generating;for(const name of ['play','previous','next','replay'])$(name).disabled=!playable;}
const player=window.BookAssistantLecturePlayer.create({container:panel,
  onFallback(){$('engine').value='browser';},
  onState(s){panel.dataset.state=s.phase;$('play').textContent=s.phase==='playing'?'暂停讲课':s.phase==='ended'?'再听一遍':s.phase==='paused'?'继续讲课':'开始讲课';$('play-status').textContent=s.message+(s.total?' · 第 '+Math.min(s.index+1,s.total)+' / '+s.total+' 句':'');$('progress').max=s.total||1;$('progress').value=s.phase==='ended'?s.total:s.index;document.getElementById('ba-lecture-badge').hidden=s.phase!=='playing';},
  onSentence(index){script.querySelectorAll('.ba-lecture-sentence').forEach((b,i)=>{b.classList.toggle('is-current',i===index);if(i===index)b.setAttribute('aria-current','true');else b.removeAttribute('aria-current');});const active=script.querySelector('[aria-current]');if(player?.phase==='playing')active?.scrollIntoView({block:'nearest'});},
  onCache:text=>{$('cache').textContent=text;}
});
function configure(){player.configure({engine:$('engine').value,rate:+$('rate').value});try{localStorage.setItem(prefsKey,JSON.stringify({engine:$('engine').value,rate:+$('rate').value}));}catch{}}
configure();$('engine').onchange=configure;$('rate').onchange=configure;
$('play').onclick=()=>player.phase==='playing'?player.pause():player.play();$('previous').onclick=()=>player.jump(player.current-1);$('next').onclick=()=>player.jump(player.current+1);$('replay').onclick=()=>{player.jump(0);player.play();};
function render(row){
  current=row;job=row?.active_job||null;script.replaceChildren();
  if(!row){player.load('','');script.textContent='这一节还没有讲稿。点击「生成本节讲稿」，让 AI 先备课。';controls();return;}
  $('focus').value=row.focus||'';
  if(row.status==='completed'){
    const chunks=player.load(row.id,row.text);let paragraph=-1,p;
    chunks.forEach((chunk,i)=>{if(chunk.paragraph!==paragraph){p=document.createElement('p');script.append(p);paragraph=chunk.paragraph;}const b=document.createElement('button');b.type='button';b.className='ba-lecture-sentence';b.textContent=chunk.text;b.onclick=()=>{player.jump(i);player.play();};p.append(b);});
    const active=script.querySelectorAll('button')[player.current];if(active){active.classList.add('is-current');active.setAttribute('aria-current','true');}
    $('status').textContent=row.source_sha256===sections?.source_sha256?'讲稿已保存在 服务器，可直接复听。':'这是之前保存的讲稿；原文已有更新，可重新生成。';
  }else{
    player.load('','');script.textContent=row.text||'AI 正在阅读本节，组织课堂讲稿…';
    $('status').textContent=row.status==='running'?'正在备课，关闭面板后仍会继续保存。':row.status==='interrupted'?'上次生成已中断，可重新生成；已返回的内容保留在下方。':'讲稿生成未完成，可重新生成；已有内容保留在下方。';
  }
  controls();
}
function detach(){source?.close();source=null;job=null;}
function watch(key){
  detach();job=key;controls();const es=new EventSource('/_assist/jobs/'+key+'/events');source=es;const parts=new Map();let errors=0;
  es.onopen=()=>{errors=0;};es.addEventListener('status',e=>{if(source===es)$('status').textContent=JSON.parse(e.data).text;});
  es.addEventListener('text',e=>{if(source!==es)return;const p=JSON.parse(e.data);parts.set(p.item,(parts.get(p.item)||'')+p.delta);script.textContent=[...parts.values()].join('\n\n');});
  es.addEventListener('done',async()=>{if(source!==es)return;const id=current.id;detach();try{const row=await api('lectures/'+id);if(disposed||current?.id!==id)return;render(row);await refreshHistory(id);}catch(e){$('status').textContent=e.message;}controls();});
  es.onerror=()=>{if(source!==es)return;if(es.readyState===EventSource.CLOSED||++errors>=5){detach();$('status').textContent='连接中断，后台仍会保存讲稿。点击「刷新记录」获取结果。';controls();}};
}
async function refreshHistory(selected='',token=requestNumber){
  const list=await api('lectures?'+params());if(disposed||token!==requestNumber)return null;history=list;$('history').replaceChildren();
  for(const row of list){const option=new Option(new Date(row.created*1000).toLocaleString('zh-CN')+' · '+({completed:'已完成',running:'生成中',failed:'未完成',interrupted:'已中断'}[row.status]||row.status),row.id);$('history').add(option);}
  if(!list.length)$('history').add(new Option('尚无讲稿',''));
  $('history').value=selected||list[0]?.id||'';return list;
}
async function loadScope(){
  const token=++requestNumber;detach();render(null);$('status').textContent='正在读取已保存的讲稿…';
  try{const list=await refreshHistory();if(disposed||token!==requestNumber)return;if(!list.length){$('status').textContent='选好本节，点击生成讲稿。';return;}const row=await api('lectures/'+list[0].id);if(disposed||token!==requestNumber)return;render(row);if(row.active_job)watch(row.active_job);}catch(e){if(token===requestNumber)$('status').textContent=e.message;}
}
function readingSection(){
  const headings=[...document.querySelectorAll('main h1,main h2,main h3,main h4,main h5,main h6')].filter(n=>!n.closest('.ba-discussion,[data-read-aloud=ignore]')&&n.getClientRects().length);
  const available=sections?.sections||[];let hash='';try{hash=decodeURIComponent(location.hash.slice(1));}catch{}
  const linked=headings.find(n=>n.id===hash),top=linked?.getBoundingClientRect().top;
  if(linked&&top>-180&&top<innerHeight*.8&&available.some(s=>s.id===hash&&s.level>=2))return hash;
  const heading=headings.filter(n=>n.getBoundingClientRect().top<innerHeight*.55).at(-1);
  if(heading&&heading.tagName!=='H1'){const match=available.find(s=>s.id===heading.id);if(match)return match.id;}
  return available.find(s=>s.level>=2)?.id||'';
}
async function init(){if(loading||sections)return;loading=true;
  try{sections=await api('lectures/sections?'+new URLSearchParams({book:cfg.book,chapter:cfg.chapter}));scope.replaceChildren(new Option('整页 · '+sections.title,''));for(const s of sections.sections.filter(s=>s.level>=2))scope.add(new Option('　'.repeat(Math.max(0,s.level-2))+s.title,s.id));scope.value=readingSection();controls();await loadScope();}catch(e){sections=null;$('status').textContent=e.message;}finally{loading=false;controls();}}
async function generate(regenerate=false){
  if(busy||job)return;const token=++requestNumber;busy=true;detach();player.pause();controls();$('status').textContent='正在读取完整小节…';
  try{const row=await api('lectures',{book:cfg.book,chapter:cfg.chapter,section:scope.value,focus:$('focus').value,regenerate});if(disposed)return;render(row);await refreshHistory(row.id);if(row.active_job)watch(row.active_job);}catch(e){$('status').textContent=e.message;}finally{busy=false;controls();}
}
$('generate').onclick=()=>generate();$('regenerate').onclick=()=>generate(true);$('cancel').onclick=async()=>{if(!job)return;try{await api('jobs/'+job+'/cancel',{});$('status').textContent='正在停止生成…';}catch(e){$('status').textContent=e.message;}};
scope.onchange=loadScope;$('here').onclick=()=>{if(!sections)return;scope.value=readingSection();loadScope();};$('refresh').onclick=()=>sections?loadScope():init();
$('history').onchange=async()=>{const id=$('history').value;if(!id)return;const token=++requestNumber;detach();try{const row=await api('lectures/'+id);if(!disposed&&token===requestNumber){render(row);if(row.active_job)watch(row.active_job);}}catch(e){$('status').textContent=e.message;}};
document.addEventListener('book-assistant:feature',e=>{if(e.detail.open&&e.detail.feature==='lecture')init();});
window.addEventListener('pagehide',()=>{disposed=true;detach();});window.addEventListener('pageshow',e=>{if(e.persisted){disposed=false;if(sections)loadScope();}});
})();
