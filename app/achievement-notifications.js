/* Silent per-unit progress; milestone chimes only. Never steal focus or play in background. */
(()=>{'use strict';
if(!document.getElementById('book-assistant-context')||!document.querySelector('main')||window.BookAchievementNotifications)return;
const key='book-assistant:achievement-notified:v1',progressKey='book-assistant:achievement-notified:v2',soundKey='book-assistant:achievement-sound';
const ids=new Set(['reading','sections','days','notes','submitted','correct']);
const counterIds=new Set([...ids,'sections:source-length-v1']);
const identity=s=>s.id==='sections'&&s.metric==='source-length-v1'?'sections:source-length-v1':s.id;
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
let seen=null,unitsSeen=null,pending=new Map(),latest=[],current=null,host=null,timeout=0,loading=null,again=false,suspended=false,audio=null,hover=false;
let soundEnabled=true;
try{soundEnabled=localStorage.getItem(soundKey)!=='off';}catch{}
const focused=()=>!suspended&&document.visibilityState==='visible'&&document.hasFocus();
const audible=()=>soundEnabled;
const quantum=s=>s.id==='reading'?600:1;
const units=s=>Math.floor(s.value/quantum(s));
function amount(s,value){
 if(s.id!=='reading')return value.toLocaleString('zh-CN')+' '+s.unit;
 const minutes=Math.floor(value/60),hours=Math.floor(minutes/60),rest=minutes%60;
 return hours?(hours.toLocaleString('zh-CN')+' 小时'+(rest?' '+rest+' 分钟':'')):minutes+' 分钟';
}
function stored(name){try{const value=JSON.parse(localStorage.getItem(name));if(value&&typeof value==='object'&&!Array.isArray(value))return value;}catch{}return null;}
function mergeSeen(){
 const saved=stored(key),progress=stored(progressKey);
 for(const levels of [saved,progress?.levels])if(levels&&typeof levels==='object'){seen=seen||{};for(const id of counterIds)if(Number.isSafeInteger(levels[id])&&levels[id]>=0)seen[id]=Math.max(seen[id]||0,levels[id]);}
 if(progress?.units&&typeof progress.units==='object'){unitsSeen=unitsSeen||{};for(const id of counterIds)if(Number.isSafeInteger(progress.units[id])&&progress.units[id]>=0)unitsSeen[id]=Math.max(unitsSeen[id]||0,progress.units[id]);}
}
function persist(){try{
 // A single record lets other tabs acknowledge a level and its progress atomically.
 localStorage.setItem(progressKey,JSON.stringify({levels:seen,units:unitsSeen}));
 localStorage.setItem(key,JSON.stringify(seen)); // Keep older open pages from replaying upgrades.
}catch{/* In-memory deduplication still works. */}}
function soundUI(){const b=host?.querySelector('.ba-award-sound');if(b){b.textContent=audible()?'♫ 音效开启':'音效关闭';b.setAttribute('aria-pressed',String(audible()));}}
function stopSound(){try{if(audio)void audio.suspend().catch(()=>{});}catch{}}
function unlock(){
 if(!focused()||!audible())return;
 try{const Context=window.AudioContext||window.webkitAudioContext;if(Context){audio=audio||new Context();void audio.resume().catch(()=>{});}}catch{}
}
function chime(){
 if(!focused()||!audible()||!audio||audio.state!=='running')return;
 try{const start=audio.currentTime;
  for(const [i,hz] of [523.25,659.25,783.99,1046.5].entries()){
   const oscillator=audio.createOscillator(),gain=audio.createGain(),t=start+i*.09;oscillator.type='sine';oscillator.frequency.value=hz;
   gain.gain.setValueAtTime(0,t);gain.gain.linearRampToValueAtTime(.025,t+.015);gain.gain.exponentialRampToValueAtTime(.0001,t+.6);
   oscillator.connect(gain);gain.connect(audio.destination);oscillator.start(t);oscillator.stop(t+.65);
   oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
  }
 }catch{}
}
function arm(){clearTimeout(timeout);if(current&&focused()&&!hover&&!host?.contains(document.activeElement))timeout=setTimeout(()=>dismiss(false),current.upgraded?8500:4500);}
function dismiss(manual){
 if(!current)return;
 const restore=manual&&host.contains(document.activeElement)?current.previousFocus:null;
 clearTimeout(timeout);host.remove();host=null;current=null;hover=false;
 if(restore?.isConnected)restore.focus({preventScroll:true});
 showNext();
}
function showNext(){
 if(!focused()||current||!window.BookMedals||window.BookWelcome?.active)return;
 mergeSeen();
 for(const [id,s] of pending){
  pending.delete(id);const previous=seen?.[id]||0,target=units(s),acknowledged=Math.max(unitsSeen?.[id]??target,Math.floor(previous*s.step/quantum(s)));
  if(target<=acknowledged&&s.level<=previous)continue;
  // Drain one earned unit at a time, including a single upgrade card at each threshold.
  // Keeping the target rather than prebuilding a queue bounds memory for large gaps.
  const next=target>acknowledged?acknowledged+1:target,value=next*quantum(s),level=Math.floor(value/s.step),upgraded=level>previous;
  seen=seen||{};unitsSeen=unitsSeen||{};seen[id]=Math.max(previous,level);unitsSeen[id]=Math.max(acknowledged,next);persist();
  if(next<target)pending.set(id,s);
  current={...s,value,level,upgraded,previousFocus:document.activeElement};
  host=el('aside','ba-award-toast'+(upgraded?'':' is-progress'));host.dataset.readAloud='ignore';host.dataset.achievement=s.id;host.dataset.notice=upgraded?'upgrade':'progress';host.setAttribute('aria-label',upgraded?'新成就提醒':'成就进度提醒');
  const medal=el('div','ba-award-medal');medal.setAttribute('aria-hidden','true');medal.innerHTML=window.BookMedals.render(s.id,level);
  const copy=el('div','ba-award-copy'),announcement=el('div');announcement.setAttribute('role','status');announcement.setAttribute('aria-live','polite');announcement.setAttribute('aria-atomic','true');
  announcement.append(el('span','ba-award-kicker',upgraded?(previous?'ACHIEVEMENT / 勋章升级':'ACHIEVEMENT / 成就解锁'):'ACHIEVEMENT / 进度更新'),el('strong','ba-award-title',s.name+(upgraded?' · Lv.'+level:' · +'+amount(s,quantum(s)))));
  announcement.append(el('span','ba-award-description','累计 '+amount(s,value)+(upgraded?' · '+window.BookMedals.material(level):' · Lv.'+level)));
  if(!upgraded){
   const completed=value-level*s.step,bar=el('div','ba-award-progress'),fill=el('span');bar.setAttribute('role','progressbar');bar.setAttribute('aria-label',s.name+'本级进度');bar.setAttribute('aria-valuemin','0');bar.setAttribute('aria-valuemax',String(s.step));bar.setAttribute('aria-valuenow',String(completed));bar.setAttribute('aria-valuetext',amount(s,completed)+' / '+amount(s,s.step));fill.style.width=(completed/s.step*100)+'%';bar.append(fill);
   announcement.append(bar,el('span','ba-award-next','距 Lv.'+(level+1)+' 还差 '+amount(s,s.step-completed)));
  }
  const actions=el('div','ba-award-actions'),link=el('a','','查看勋章 ↗'),sound=el('button','ba-award-sound');link.href='/achievements';link.target='_blank';link.rel='noopener';sound.type='button';
  sound.addEventListener('click',()=>{soundEnabled=!audible();try{localStorage.setItem(soundKey,soundEnabled?'on':'off');}catch{}soundUI();if(soundEnabled)unlock();else stopSound();});
  actions.append(link);if(upgraded)actions.append(sound);copy.append(announcement,actions);
  const close=el('button','ba-award-close','×');close.type='button';close.setAttribute('aria-label','关闭成就提醒');close.addEventListener('click',()=>dismiss(true));
  host.append(medal,copy,close);document.body.append(host);soundUI();
  host.addEventListener('mouseenter',()=>{hover=true;clearTimeout(timeout);});host.addEventListener('mouseleave',()=>{hover=false;arm();});
  host.addEventListener('focusin',()=>clearTimeout(timeout));host.addEventListener('focusout',()=>queueMicrotask(arm));
  if(upgraded){chime();window.BookCompanion?.trigger('achievement',s.name+' · Lv.'+level,id+'-'+level);}arm();break;
 }
}
function receive(series){
 latest=series.filter(s=>ids.has(s.id)&&Number.isSafeInteger(s.level)&&s.level>=0&&Number.isFinite(s.step)&&s.step>0&&Number.isFinite(s.value)&&s.value>=0&&Number.isSafeInteger(units(s))&&Math.floor(s.value/s.step)===s.level&&typeof s.name==='string'&&typeof s.unit==='string');
 if(latest.length!==ids.size)return;
 mergeSeen();
 const first=!seen;seen=seen||{};unitsSeen=unitsSeen||{};
 for(const s of latest){const id=identity(s);seen[id]??=s.level;unitsSeen[id]??=units(s);}
 persist();if(first)return;
 for(const s of latest){const id=identity(s);if(s.level>seen[id]||units(s)>unitsSeen[id])pending.set(id,s);}
 showNext();
}
async function refresh(){
 if(!focused())return;
 if(loading){again=true;return loading;}
 loading=(async()=>{try{
  const response=await fetch('/_assist/achievements/progress',{credentials:'same-origin',cache:'no-store'});
  if(!response.ok)throw Error();const data=await response.json();
  if(Array.isArray(data.series)&&data.series.length===ids.size&&new Set(data.series.map(s=>s.id)).size===ids.size){document.dispatchEvent(new CustomEvent('book-assistant:achievement-progress',{detail:data}));receive(data.series);}
 }catch{/* Retry later; an offline page must not fabricate achievements. */}})();
 try{await loading;}finally{loading=null;if(again){again=false;void refresh();}}
}
function visibility(){
 if(!focused()){if(host)host.hidden=true;clearTimeout(timeout);stopSound();return;}
 if(audio&&audible())try{void audio.resume().catch(()=>{});}catch{}
 if(host){host.hidden=false;arm();}showNext();void refresh();
}
window.BookAchievementNotifications={refresh};
document.addEventListener('book-assistant:welcome',e=>{if(!e.detail?.active)showNext();});
document.addEventListener('pointerdown',unlock,{capture:true,passive:true});document.addEventListener('keydown',unlock,{capture:true});
addEventListener('focus',visibility);addEventListener('blur',visibility);document.addEventListener('visibilitychange',visibility);
addEventListener('pagehide',()=>{suspended=true;visibility();});addEventListener('pageshow',()=>{suspended=false;visibility();});
addEventListener('storage',e=>{if(e.key===key||e.key===progressKey){mergeSeen();showNext();}if(e.key===soundKey){try{soundEnabled=localStorage.getItem(soundKey)!=='off';}catch{}soundUI();if(!audible())stopSound();}});
setInterval(()=>void refresh(),10000);void refresh();
})();
