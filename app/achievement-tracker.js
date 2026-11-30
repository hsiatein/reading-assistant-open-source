/* Count only intervals observed while this book document is visible and focused. */
(()=>{'use strict';
const config=document.getElementById('book-assistant-context'),main=document.querySelector('main');
if(!config||!main||window.BookAchievementTracker)return;
const cfg=JSON.parse(config.textContent);
if(/(?:^|\/)(?:print|toc|404)\.html$/.test(cfg.chapter))return;
window.BookAchievementTracker=true;
if(window.BookAssistantHost?.managesFocusTime){
  const meter=document.getElementById('ba-achievement-meter');
  if(meter)meter.textContent='专注时间由 VS Code 窗口统一统计';
  return;
}
const base='/_assist/achievements',headers={'Content-Type':'application/json','X-Book-Assistant':'1'};
const meter=document.getElementById('ba-achievement-meter');
let origin=0,clock=0,ready=false,active=false,last=performance.now(),seconds=0,queue=[],inflight=0,suspended=false;
const focused=()=>!suspended&&window.BookAssistantHost?.active!==false&&document.visibilityState==='visible'&&document.hasFocus();
const now=()=>origin+(performance.now()-clock)/1000;
function display(){if(meter)meter.textContent='本页专注 '+Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0')+' · '+(!ready?'正在同步计时':active?'切出即暂停':'计时已暂停');}
function sample(){
  const end=performance.now(),elapsed=(end-last)/1000;
  if(ready&&active&&elapsed>0&&elapsed<=5){
    const interval={start:origin+(last-clock)/1000,end:origin+(end-clock)/1000};
    const tail=queue.at(-1);
    if(tail&&Math.abs(tail.end-interval.start)<.002&&interval.end-tail.start<=10)tail.end=interval.end;
    else queue.push(interval);
    seconds+=elapsed;
  }
  last=end;active=ready&&focused();display();
}
async function flush(keepalive=false){
  if(!ready||(!keepalive&&inflight))return;
  queue=queue.filter(i=>i.start>=now()-110).slice(-12);
  if(!queue.length)return;
  const batch=queue.splice(0,12);inflight++;
  try{
    const r=await fetch(base+'/focus',{method:'POST',headers,credentials:'same-origin',keepalive,body:JSON.stringify({book:cfg.book,chapter:cfg.chapter,intervals:batch})});
    if(!r.ok)throw Error('保存计时失败');
    void window.BookAchievementNotifications?.refresh();
  }catch{queue=[...batch,...queue].filter(i=>i.start>=now()-110).slice(-12);}
  finally{inflight--;}
}
function transition(){sample();if(!active)void flush(true);}
addEventListener('book-assistant-host-focus',transition);
addEventListener('focus',transition);addEventListener('blur',()=>{sample();active=false;display();void flush(true);});
document.addEventListener('visibilitychange',transition);
addEventListener('pagehide',()=>{sample();suspended=true;active=false;void flush(true);});
addEventListener('pageshow',()=>{suspended=false;last=performance.now();active=ready&&focused();display();});
setInterval(sample,1000);setInterval(()=>void flush(),10000);
async function init(){
  try{
    const r=await fetch(base+'/progress',{credentials:'same-origin',cache:'no-store'});if(!r.ok)throw Error();
    const data=await r.json();if(!Number.isFinite(data.server_time))throw Error();
    origin=data.server_time;clock=last=performance.now();ready=true;active=focused();display();
  }catch{display();setTimeout(init,30000);}
}
display();void init();
})();
