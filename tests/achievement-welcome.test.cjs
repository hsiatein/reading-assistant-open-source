const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const read=n=>fs.readFileSync(path.join(__dirname,'../app',n),'utf8');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
const ids=['reading','sections','days','notes','submitted','correct'],key='book-assistant:welcome:v1';
const progress=(levels=[2,1,0,3,0,0])=>({user_level:levels.reduce((a,b)=>a+b,0),series:ids.map((id,i)=>{const step=id==='reading'?7200:id==='days'?5:10;return{id,name:id,value:levels[i]*step,level:levels[i],step,unit:id==='reading'?'小时':'次'};})});
async function fixture({focused=true,prefs,blocked=false,offline=false,hold=null,book=false,gallery=false,username=''}={}){
 const dom=new JSDOM('<a href="/achievements" data-ba-user-level></a><main><h1>书库</h1><textarea></textarea></main><input type="checkbox" id="ba-welcome-enabled"><input type="checkbox" id="ba-welcome-sound"><button id="ba-welcome-preview"></button><section id="ba-feature-read"></section>'+(book?'<script id="book-assistant-context">{}</script>':''),{url:'http://reader.test/',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,timers=new Map(),calls=[],counts={plays:0,pauses:0,native:0,cancels:0};let serial=0,visible=true,now=0;
 if(gallery)w.document.body.setAttribute('data-ba-welcome-settings-only','');
 w.Date.now=()=>now;
 w.document.hasFocus=()=>focused;Object.defineProperty(w.document,'visibilityState',{get:()=>visible?'visible':'hidden'});
 w.setTimeout=(fn,ms)=>{timers.set(++serial,{fn,ms,due:now+ms});return serial;};w.clearTimeout=id=>timers.delete(id);w.setInterval=()=>++serial;
 w.HTMLMediaElement.prototype.play=async function(){counts.plays++;if(blocked)throw new w.DOMException('blocked','NotAllowedError');};
 w.HTMLMediaElement.prototype.pause=function(){counts.pauses++;};w.HTMLMediaElement.prototype.load=function(){};
 w.speechSynthesis={speaking:false,getVoices:()=>[{lang:'zh-CN',localService:true}],speak(u){counts.native++;counts.utterance=u;},cancel(){counts.cancels++;}};w.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
 if(prefs)w.localStorage.setItem(key,JSON.stringify(prefs));
 w.fetch=async(url,options={})=>{calls.push({url,options});if(url.endsWith('/welcome/audio')){if(hold)await hold;if(offline)return{ok:false};return{ok:true,json:async()=>({...progress(),username,items:[{state:'ready',key:'a'.repeat(64),url:'/_assist/speech/audio/'+'a'.repeat(64)+'.wav'}]})};}return{ok:true,json:async()=>({...progress(),username})};};
 w.eval(read('achievement-medals.js'));w.eval(read('achievement-welcome.js'));await settle();
 return{w,calls,counts,timers,card:()=>w.document.querySelector('.ba-welcome'),async advance(ms){const end=now+ms;for(;;){const next=[...timers].filter(([,t])=>t.due<=end).sort((a,b)=>a[1].due-b[1].due)[0];if(!next)break;now=next[1].due;timers.delete(next[0]);next[1].fn();await settle();}now=end;await settle();},async focus(value){focused=value;w.dispatchEvent(new w.Event(value?'focus':'blur'));await settle();},async visibility(value){visible=value;w.document.dispatchEvent(new w.Event('visibilitychange'));await settle();},unblock(){blocked=false;},async gesture(){w.document.querySelector('main').dispatchEvent(new w.Event('pointerdown',{bubbles:true}));await settle();},close(){w.close();}};
}
test('library and book loads welcome every time with six medals, exact total and no focus theft',async()=>{
 for(const book of [false,true,false]){const f=await fixture({book});try{
  assert.equal(f.card().querySelectorAll('.ba-welcome-medal').length,6);
  assert.equal(f.card().querySelector('h2').textContent,'欢迎回来，尊贵的6级用户大人。');
  assert.doesNotMatch(f.card().textContent,/所有成就等级之和/);
  assert.equal(f.card().querySelector('.ba-welcome-actions'),null);assert.equal(f.card().querySelector('.ba-welcome-hint'),null);
  assert.equal(f.w.document.querySelector('[data-ba-user-level]').textContent,'Lv.6');
  assert.equal(f.counts.plays,1);assert.equal(f.w.document.activeElement,f.w.document.body);
  assert.equal(f.w.sessionStorage.length,0);
  const req=f.calls.find(c=>c.url.endsWith('/welcome/audio'));assert.match(JSON.parse(req.options.body).session,/^welcome-/);
  assert.equal(f.w.BookWelcome.active,true);f.card().querySelector('.ba-welcome-close').click();assert.equal(f.w.BookWelcome.active,true);f.w.document.getElementById('ba-welcome-audio').onended();assert.equal(f.w.BookWelcome.active,false);
 }finally{f.close();}}
});
test('anywhere click dismisses blocked autoplay instead of restarting audio',async()=>{
 const f=await fixture({blocked:true});try{
  assert.ok(f.card());f.unblock();await f.gesture();
  assert.equal(f.card(),null);assert.equal(f.counts.plays,1);assert.equal(f.calls.filter(c=>c.url.endsWith('/welcome/audio')).length,1);
  assert.equal(f.w.BookWelcome.active,false);
 }finally{f.close();}
});
test('disabled and muted preferences avoid synthesis while keeping live level badges',async()=>{
 for(const prefs of [{enabled:false,sound:true},{enabled:true,sound:false}]){const f=await fixture({prefs});try{
  assert.equal(!!f.card(),prefs.enabled);assert.equal(f.counts.plays,0);assert.equal(f.calls.filter(c=>c.url.endsWith('/welcome/audio')).length,0);
  f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:achievement-progress',{detail:progress([3,1,0,3,0,0])}));
  assert.equal(f.w.document.querySelector('[data-ba-user-level]').textContent,'Lv.7');
 }finally{f.close();}}
});
test('offline voice falls back to Chinese browser speech with the same level',async()=>{
 const f=await fixture({offline:true});try{assert.equal(f.counts.native,1);assert.equal(f.counts.utterance.text,'欢迎回来，尊贵的6级用户大人。');assert.equal(f.card().querySelector('.ba-welcome-hint'),null);}finally{f.close();}
});

test('personal greeting is identical in displayed and fallback speech, with plain text names',async()=>{
 for(const username of ['小羽','<img src=x onerror=alert(1)>']){
  const f=await fixture({offline:true,username});try{
   const phrase='欢迎回来，尊贵的6级用户'+username+'大人。';
   assert.equal(f.card().querySelector('h2').textContent,phrase);assert.equal(f.counts.utterance.text,phrase);
   assert.equal(f.card().querySelector('img'),null);
  }finally{f.close();}
 }
});

test('changing the reader profile releases previous greeting audio without reopening welcome',async()=>{
 const f=await fixture({username:'小羽'});try{
  f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:profile-changed',{detail:{username:'阿青',revision:2}}));
  assert.equal(f.card(),null);assert.equal(f.w.document.getElementById('ba-welcome-audio').getAttribute('src'),null);
  assert.ok(f.calls.some(c=>c.url.endsWith('/release')));assert.equal(f.counts.plays,1);
 }finally{f.close();}
});
test('background tab defers welcome; leaving stops voice and cancels an in-flight session',async()=>{
 let resolve;const f=await fixture({focused:false,hold:new Promise(r=>resolve=r)});try{
  assert.equal(f.card(),null);await f.focus(true);assert.ok(f.card());
  await f.focus(false);assert.equal(f.card().hidden,true);assert.equal(f.counts.plays,0);
  assert.equal(f.calls.filter(c=>c.url.endsWith('/release')).length,1);
  resolve();await settle();assert.equal(f.counts.plays,0);
  await f.focus(true);assert.equal(f.counts.plays,1);assert.equal(f.calls.filter(c=>c.url.endsWith('/welcome/audio')).length,2);
  await f.visibility(false);assert.ok(f.card().hidden);assert.equal(f.counts.plays,1);
 }finally{f.close();}
});
test('reading and editing take priority, and progress does not change the phrase under current audio',async()=>{
 const f=await fixture();try{
  f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:achievement-progress',{detail:progress([3,1,0,3,0,0])}));
  assert.match(f.card().querySelector('h2').textContent,/6级/);assert.equal(f.w.document.querySelector('[data-ba-user-level]').textContent,'Lv.7');
  const pauses=f.counts.pauses;
  f.w.document.getElementById('ba-feature-read').dataset.state='playing';
  f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:speech-owner',{detail:'read'}));
  assert.ok(f.counts.pauses>pauses);await f.advance(1000);assert.equal(f.counts.plays,1);
  f.w.document.getElementById('ba-feature-read').dataset.state='idle';
  const area=f.w.document.querySelector('textarea');area.focus();area.dispatchEvent(new f.w.Event('input',{bubbles:true}));
  await f.advance(1000);assert.equal(f.counts.plays,1);
 }finally{f.close();}
});

test('seven-second deadline survives hover, focus and speech completion',async()=>{
 const f=await fixture();try{
  await f.advance(2000);f.card().dispatchEvent(new f.w.Event('mouseenter'));f.card().querySelector('.ba-welcome-close').focus();
  f.w.document.getElementById('ba-welcome-audio').onended();
  await f.advance(4999);assert.ok(f.card());await f.advance(1);assert.equal(f.card(),null);assert.equal(f.w.BookWelcome.active,false);
 }finally{f.close();}
});
test('slow audio preparation cannot hold the card open or play after its deadline',async()=>{
 let resolve;const f=await fixture({hold:new Promise(r=>resolve=r)});try{
  await f.advance(6999);assert.ok(f.card());await f.advance(1);assert.equal(f.card(),null);
  assert.equal(f.calls.filter(c=>c.url.endsWith('/release')).length,1);resolve();await settle();assert.equal(f.counts.plays,0);
 }finally{f.close();}
});

test('automatic dismissal preserves both cached audio and browser speech until completion',async()=>{
 for(const offline of [false,true]){
  const f=await fixture({offline});try{
   const pauses=f.counts.pauses,cancels=f.counts.cancels;
   await f.advance(6999);assert.ok(f.card());await f.advance(1);assert.equal(f.card(),null);
   assert.equal(f.counts.pauses,pauses);assert.equal(f.counts.cancels,cancels);assert.equal(f.w.BookWelcome.active,true);
   if(!offline){assert.equal(f.calls.filter(c=>c.url.endsWith('/release')).length,0);f.w.document.getElementById('ba-welcome-audio').onended();}
   else f.counts.utterance.onend();
   assert.equal(f.w.BookWelcome.active,false);assert.equal(f.card(),null);
   assert.equal(f.counts.plays+f.counts.native,1);
  }finally{f.close();}
 }
});

test('manual dismissal preserves native speech; later narration or leaving still releases voice ownership',async()=>{
 for(const action of ['read','pagehide','blur','mute']){
  const f=await fixture({offline:true,gallery:action==='blur'});try{
   if(action==='blur'){f.w.document.getElementById('ba-welcome-preview').click();await settle();}
   const utterance=f.counts.utterance,cancels=f.counts.cancels;
   await f.gesture();assert.equal(f.card(),null);assert.equal(f.counts.utterance,utterance);assert.equal(f.counts.cancels,cancels);
   if(action==='read')f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:speech-owner',{detail:'read'}));
   else if(action==='pagehide')f.w.dispatchEvent(new f.w.Event('pagehide'));
   else if(action==='mute'){const input=f.w.document.getElementById('ba-welcome-sound');input.checked=false;input.dispatchEvent(new f.w.Event('change'));}
   else await f.focus(false);
   assert.equal(f.counts.cancels,cancels+1);assert.equal(f.w.BookWelcome.active,false);
  }finally{f.close();}
 }
});
test('clicking card, page control or right-click closes without swallowing the original event',async()=>{
 for(const target of ['inside','control','right-click']){
  const f=await fixture();try{
   let handled=0;const node=target==='inside'?f.card().querySelector('h2'):f.w.document.querySelector('textarea');
   const name=target==='right-click'?'contextmenu':'click';node.addEventListener(name,()=>handled++);
   const event=new f.w.MouseEvent(name,{bubbles:true,cancelable:true});node.dispatchEvent(event);
   assert.equal(f.card(),null);assert.equal(event.defaultPrevented,false);assert.equal(handled,1);
   assert.match(f.w.document.getElementById('ba-welcome-audio').getAttribute('src'),/\.wav$/);assert.equal(f.counts.pauses,0);
  }finally{f.close();}
 }
});
test('closing before a late response suppresses sound; restored page welcomes again',async()=>{
 let resolve;const f=await fixture({hold:new Promise(r=>resolve=r)});try{
  f.card().querySelector('.ba-welcome-close').click();resolve();await settle();assert.equal(f.counts.plays,0);
  f.w.dispatchEvent(new f.w.Event('pagehide'));f.w.dispatchEvent(new f.w.PageTransitionEvent('pageshow',{persisted:true}));await settle();
  assert.ok(f.card());assert.equal(f.counts.plays,1);
 }finally{f.close();}
});
test('milestone notifications wait for the welcome instead of consuming queued awards',async()=>{
 const f=await fixture({book:true,prefs:{enabled:true,sound:false}});try{
  const seen=Object.fromEntries(ids.map(id=>[id,0]));f.w.localStorage.setItem('book-assistant:achievement-notified:v1',JSON.stringify(seen));
  f.w.eval(read('achievement-notifications.js'));await settle();assert.equal(f.w.document.querySelector('.ba-award-toast'),null);
  assert.equal(JSON.parse(f.w.localStorage.getItem('book-assistant:achievement-notified:v1')).reading,0);
  f.card().querySelector('.ba-welcome-close').click();assert.match(f.w.document.querySelector('.ba-award-toast').textContent,/reading · Lv.2/);
 }finally{f.close();}
});

test('standalone page owns welcome settings without greeting on entry; preview preserves disabled preference',async()=>{
 const settingsHTML=read('settings.html');assert.match(settingsHTML,/id="ba-welcome-enabled"/);assert.match(settingsHTML,/data-ba-welcome-settings-only/);assert.doesNotMatch(read('achievements.html'),/id="ba-welcome-enabled"/);assert.doesNotMatch(read('panel.html'),/id="ba-welcome-enabled"/);
 const f=await fixture({gallery:true,prefs:{enabled:false,sound:true}});try{
  assert.equal(f.card(),null);assert.equal(f.calls.filter(c=>!c.url.endsWith('/progress')).length,0);assert.equal(f.w.BookWelcome.active,false);
  await f.focus(false);await f.focus(true);assert.equal(f.calls.filter(c=>!c.url.endsWith('/progress')).length,0);
  f.w.document.getElementById('ba-welcome-preview').click();await settle();assert.ok(f.card());assert.equal(f.counts.plays,1);
  assert.equal(JSON.parse(f.w.localStorage.getItem(key)).enabled,false);assert.equal(f.w.document.getElementById('ba-welcome-enabled').checked,false);
  await f.advance(7000);assert.equal(f.card(),null);
  const checkbox=f.w.document.getElementById('ba-welcome-enabled');checkbox.checked=true;checkbox.dispatchEvent(new f.w.Event('change'));
  assert.equal(JSON.parse(f.w.localStorage.getItem(key)).enabled,true);assert.equal(f.card(),null);
  f.w.dispatchEvent(new f.w.Event('pagehide'));f.w.dispatchEvent(new f.w.PageTransitionEvent('pageshow',{persisted:true}));await settle();assert.equal(f.card(),null);
 }finally{f.close();}
});
