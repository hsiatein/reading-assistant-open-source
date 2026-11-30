/* Viewport coverage of immutable source weights; never measure document scrollHeight. */
(()=>{'use strict';
const config=document.getElementById('book-assistant-context'),main=document.querySelector('main');
if(!config||!main||window.BookSourceLength)return;
const cfg=JSON.parse(config.textContent);
if(!cfg.sourceExtentRevision||/(?:^|\/)(?:print|toc|404)\.html$/.test(cfg.chapter))return;
window.BookSourceLength=true;
const endpoint='/_assist/achievements/extent',headers={'Content-Type':'application/json','X-Book-Assistant':'1'};
const storage='book-assistant:source-length:v1:'+JSON.stringify([cfg.book,cfg.chapter,cfg.sourceExtentRevision]);
const ignore='.ba-notebook,.ba-discussion,.book-assistant,[data-read-aloud="ignore"],nav,aside';
const nodes=[...main.querySelectorAll('[data-ba-source]')].filter(n=>!n.closest(ignore));
const byId=new Map(nodes.map(n=>[n.dataset.baSource,n])),near=new Set(),seen=new Map(),queue=new Map();
let ready=false,busy=false,suspended=false,unit=1,total=0,observer=null;
const focused=()=>!suspended&&window.BookAssistantHost?.active!==false&&document.visibilityState==='visible'&&document.hasFocus()&&!window.BookWelcome?.active&&!document.querySelector('.ba-nb-fullscreen');
const meter=document.createElement('p');meter.id='ba-source-meter';meter.dataset.readAloud='ignore';
document.getElementById('ba-achievement-meter')?.after(meter);
const merge=intervals=>{const result=[];for(const pair of intervals.sort((a,b)=>a[0]-b[0])){const tail=result.at(-1);if(tail&&pair[0]<=tail[1])tail[1]=Math.max(tail[1],pair[1]);else result.push([...pair]);}return result;};
function subtract(intervals,covered){let result=intervals.map(x=>[...x]);for(const [a,b]of covered){const next=[];for(const [x,y]of result){if(b<=x||a>=y)next.push([x,y]);else{if(x<a)next.push([x,a]);if(y>b)next.push([b,y]);}}result=next;}return result;}
function add(map,id,intervals){if(intervals.length)map.set(id,merge([...(map.get(id)||[]),...intervals]));}
const records=map=>[...map].flatMap(([block,ranges])=>ranges.map(([start,end])=>({block,start,end})));
function save(){try{const rows=records(queue);if(rows.length)localStorage.setItem(storage,JSON.stringify(rows));else localStorage.removeItem(storage);}catch{}}
function display(message){const count=[...seen.values()].flat().reduce((n,[a,b])=>n+b-a,0);meter.textContent=message||'本章已扫过 '+(count/unit).toFixed(2)+' / '+(total/unit).toFixed(2)+' 原文单元 · 重复不计';}
function sample(){
 if(!ready||!focused())return;
 for(const node of observer?near:nodes){
  if(!node.isConnected||node.closest(ignore+', [inert], [hidden], [aria-hidden="true"]')||!node.getClientRects().length)continue;
  const closed=node.closest('details:not([open])');if(closed&&!closed.querySelector('summary')?.contains(node))continue;
  const style=getComputedStyle(node);if(style.visibility==='hidden'||style.visibility==='collapse'||style.display==='none')continue;
  const rect=node.getBoundingClientRect();if(rect.height<=0||rect.width<=0||rect.bottom<=0||rect.top>=innerHeight||rect.right<=0||rect.left>=innerWidth)continue;
  const length=Number(node.dataset.baLength),start=Math.max(0,Math.floor(length*Math.max(0,-rect.top)/rect.height)),end=Math.min(length,Math.ceil(length*Math.min(rect.height,innerHeight-rect.top)/rect.height));
  if(!Number.isSafeInteger(length)||length<=0||end<=start)continue;
  const fresh=subtract([[start,end]],seen.get(node.dataset.baSource)||[]);
  add(seen,node.dataset.baSource,fresh);add(queue,node.dataset.baSource,fresh);
 }
 display();
}
async function flush(keepalive=false){
 save();if(!ready||busy)return;
 const batch=records(queue).slice(0,128);if(!batch.length)return;
 busy=true;
 try{
  const response=await fetch(endpoint,{method:'POST',headers,credentials:'same-origin',keepalive,
   body:JSON.stringify({book:cfg.book,chapter:cfg.chapter,revision:cfg.sourceExtentRevision,ranges:batch})});
  if(response.status===409){ready=false;display('原文版本已变化，请刷新页面继续累计。');return;}
  if(!response.ok)throw Error('offline');const result=await response.json();
  for(const row of batch){const rest=subtract(queue.get(row.block)||[],[[row.start,row.end]]);if(rest.length)queue.set(row.block,rest);else queue.delete(row.block);}
  save();display();void window.BookAchievementNotifications?.refresh();
  if(result.new_units>0)window.BookCompanion?.trigger('section','累计扫过 '+Math.floor(result.units)+' 个原文单元','extent-unit-'+Math.floor(result.units));
 }catch{display('原文阅读长度暂存于此浏览器，连接恢复后同步。');}
 finally{busy=false;}
}
async function init(){
 try{
  const response=await fetch(endpoint+'?'+new URLSearchParams({book:cfg.book,chapter:cfg.chapter,revision:cfg.sourceExtentRevision}),{credentials:'same-origin',cache:'no-store'});
  if(!response.ok)throw Error('source unavailable');const data=await response.json();
  if(data.revision!==cfg.sourceExtentRevision){display('原文版本已变化，请刷新页面继续累计。');return;}
  const lengths=new Map(data.blocks.map(b=>[b.id,b.length]));unit=data.unit_characters;total=data.total;
  if(!(unit>0))throw Error('invalid baseline');
  const accept=(row,pending=false)=>{const node=byId.get(row.block),length=lengths.get(row.block);if(!node||Number(node.dataset.baLength)!==length||!Number.isSafeInteger(row.start)||!Number.isSafeInteger(row.end)||row.start<0||row.end>length||row.end<=row.start)return;const fresh=subtract([[row.start,row.end]],seen.get(row.block)||[]);add(seen,row.block,fresh);if(pending)add(queue,row.block,fresh);};
  for(const row of data.seen)accept(row);
  try{const pending=JSON.parse(localStorage.getItem(storage)||'[]');if(Array.isArray(pending))for(const row of pending.slice(0,10000))accept(row,true);}catch{}
  if(window.IntersectionObserver){observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting)near.add(entry.target);else near.delete(entry.target);});for(const node of nodes)observer.observe(node);}
  ready=true;display();sample();
 }catch{display('正在等待原文长度同步…');setTimeout(()=>void init(),30000);}
}
setInterval(sample,500);setInterval(()=>void flush(),10000);
addEventListener('blur',()=>void flush(true));
addEventListener('book-assistant-host-focus',()=>{if(focused())sample();else void flush(true);});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')void flush(true);else sample();});
addEventListener('pagehide',()=>{sample();suspended=true;void flush(true);});
addEventListener('pageshow',()=>{suspended=false;sample();});
addEventListener('online',()=>void flush());
display('正在同步原文长度…');void init();
})();
