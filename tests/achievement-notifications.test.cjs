const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const read=n=>fs.readFileSync(path.join(__dirname,'../app',n),'utf8');
const settle=async()=>{for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));};
const ids=['reading','sections','days','notes','submitted','correct'];
const key='book-assistant:achievement-notified:v1',sound='book-assistant:achievement-sound';
const progressKey='book-assistant:achievement-notified:v2';
async function fixture({levels={},values={},saved,progressSaved,muted=false,focused=true,metric}={}){
 const dom=new JSDOM('<main><h1>阅读中的章节</h1><textarea id="answer"></textarea></main><script id="book-assistant-context">{"book":"sample","chapter":"a.html"}</script>',{url:'http://reader.test/b/sample/a.html',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,timers=new Map(),counts={tones:0,contexts:0,requests:0},companion=[];let fail=false,visible=true,serial=0,hold=null;
 w.document.hasFocus=()=>focused;Object.defineProperty(w.document,'visibilityState',{get:()=>visible?'visible':'hidden'});
 w.setTimeout=(fn,ms)=>{const id=++serial;timers.set(id,{fn,ms});return id;};w.clearTimeout=id=>timers.delete(id);w.setInterval=()=>++serial;
 if(saved)w.localStorage.setItem(key,JSON.stringify(saved));if(progressSaved)w.localStorage.setItem(progressKey,JSON.stringify(progressSaved));if(muted)w.localStorage.setItem(sound,'off');
 w.BookCompanion={trigger:(...args)=>companion.push(args)};
 w.AudioContext=class{constructor(){counts.contexts++;this.state='suspended';this.currentTime=0;}async resume(){this.state='running';}async suspend(){this.state='suspended';}createOscillator(){return{frequency:{},connect(){},start(){counts.tones++;},stop(){},disconnect(){}};}createGain(){return{gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){},disconnect(){}};}};
 w.fetch=async()=>{counts.requests++;if(hold)await hold;if(fail)throw Error('offline');return{ok:true,json:async()=>({series:ids.map(id=>{const step=id==='reading'?7200:id==='days'?5:10,value=values[id]??(levels[id]||0)*step;return{id,name:id,value,metric:id==='sections'?metric:undefined,level:Math.floor(value/step),step,unit:id==='sections'&&metric?'单元':id==='reading'?'小时':id==='days'?'天':'次'};})})};};
 w.eval(read('achievement-medals.js'));w.eval(read('achievement-notifications.js'));await settle();
 return{w,levels,values,counts,timers,companion,toast:()=>w.document.querySelector('.ba-award-toast'),async refresh(){await w.BookAchievementNotifications.refresh();await settle();},
  gesture(){w.document.dispatchEvent(new w.Event('pointerdown'));},async focus(v){focused=v;w.dispatchEvent(new w.Event(v?'focus':'blur'));await settle();},
  async visibility(v){visible=v;w.document.dispatchEvent(new w.Event('visibilitychange'));await settle();},
  async expire(){for(const [id,t] of [...timers])if(t.ms===8500||t.ms===4500){timers.delete(id);t.fn();}await settle();},
  fail(v){fail=v;},hold(p){hold=p;},close(){w.close();}};
}
test('first use seeds existing levels; upgrades notify once and never take focus',async()=>{
 const f=await fixture({values:{reading:35999,notes:20}});
 try{
  assert.equal(f.toast(),null);assert.equal(f.counts.contexts,0);
  const editor=f.w.document.getElementById('answer');editor.focus();f.values.reading=36000;await f.refresh();
  assert.match(f.toast().textContent,/勋章升级/);assert.match(f.toast().textContent,/reading · Lv.5/);assert.match(f.toast().textContent,/10 小时/);assert.equal(f.w.document.activeElement,editor);assert.equal(f.counts.tones,0);
  const saved=f.w.localStorage.getItem(key);await f.refresh();await f.expire();await f.refresh();assert.equal(f.toast(),null);
  const reloaded=await fixture({values:f.values,saved:JSON.parse(saved),progressSaved:JSON.parse(f.w.localStorage.getItem(progressKey))});try{assert.equal(reloaded.toast(),null);}finally{reloaded.close();}
 }finally{f.close();}
});
test('simultaneous awards queue; each later increment is shown and manual close restores editor',async()=>{
 const f=await fixture({values:{sections:9,notes:9}});
 try{
  const editor=f.w.document.getElementById('answer');editor.focus();f.values.sections=10;f.values.notes=10;await f.refresh();
  assert.match(f.toast().textContent,/成就解锁/);assert.match(f.toast().textContent,/sections · Lv.1/);
  f.values.notes=11;await f.refresh();const close=f.toast().querySelector('.ba-award-close');close.focus();close.click();
  assert.equal(f.w.document.activeElement,editor);assert.match(f.toast().textContent,/notes · Lv.1/);assert.equal(f.w.document.querySelectorAll('.ba-award-toast').length,1);
  await f.expire();assert.equal(f.toast().dataset.notice,'progress');assert.match(f.toast().textContent,/累计 11 次/);await f.expire();assert.equal(f.toast(),null);
 }finally{f.close();}
});
test('audio needs prior interaction, follows shared mute and never plays in background',async()=>{
 const f=await fixture({values:{correct:9}});
 try{
  f.gesture();await settle();f.values.correct=10;await f.refresh();assert.equal(f.counts.tones,4);
  f.toast().querySelector('.ba-award-sound').click();assert.equal(f.w.localStorage.getItem(sound),'off');await f.expire();
  f.values.correct=11;await f.refresh();assert.equal(f.counts.tones,4);await f.expire();
  await f.focus(false);const requests=f.counts.requests;f.values.correct=12;await f.refresh();assert.equal(f.counts.requests,requests);assert.equal(f.toast(),null);
  await f.focus(true);assert.match(f.toast().textContent,/累计 12 次/);assert.equal(f.counts.tones,4);
 }finally{f.close();}
});
test('muted startup creates no audio context and external mute updates controls',async()=>{
 const f=await fixture({muted:true,values:{notes:9}});
 try{
  f.gesture();assert.equal(f.counts.contexts,0);f.values.notes=10;await f.refresh();assert.match(f.toast().textContent,/音效关闭/);
  f.w.localStorage.setItem(sound,'on');f.w.dispatchEvent(new f.w.StorageEvent('storage',{key:sound}));assert.match(f.toast().textContent,/音效开启/);
 }finally{f.close();}
});
test('hover and keyboard interaction pause expiry; hidden and BFCache suspend notices',async()=>{
 const f=await fixture({values:{days:4}});
 try{
  f.values.days=5;await f.refresh();f.toast().dispatchEvent(new f.w.Event('mouseenter'));await f.expire();assert.ok(f.toast());
  f.toast().dispatchEvent(new f.w.Event('mouseleave'));const link=f.toast().querySelector('a');link.focus();await f.expire();assert.ok(f.toast());
  assert.equal(link.target,'_blank');f.w.document.getElementById('answer').focus();await settle();
  await f.visibility(false);assert.equal(f.toast().hidden,true);await f.expire();assert.ok(f.toast());
  await f.visibility(true);assert.equal(f.toast().hidden,false);
  f.w.dispatchEvent(new f.w.Event('pagehide'));assert.equal(f.toast().hidden,true);f.w.dispatchEvent(new f.w.Event('pageshow'));await settle();assert.equal(f.toast().hidden,false);
  await f.expire();assert.equal(f.toast(),null);
 }finally{f.close();}
});
test('in-flight background results defer awards until focus; failed reads retry without fabricated levels',async()=>{
 const f=await fixture({values:{notes:9}});
 try{
  f.fail(true);f.values.notes=10;await f.refresh();assert.equal(f.toast(),null);f.fail(false);
  let release;f.hold(new Promise(r=>release=r));const request=f.refresh();await f.focus(false);release();await request;
  assert.equal(f.toast(),null);assert.equal(JSON.parse(f.w.localStorage.getItem(key)).notes,0);
  f.hold(null);await f.focus(true);assert.match(f.toast().textContent,/notes · Lv.1/);
 }finally{f.close();}
});
test('another tab acknowledging a queued award prevents duplicate display',async()=>{
 const f=await fixture({values:{sections:9,notes:9}});
 try{
  f.values.sections=10;f.values.notes=10;await f.refresh();const saved=JSON.parse(f.w.localStorage.getItem(key));saved.notes=1;
  f.w.localStorage.setItem(key,JSON.stringify(saved));f.w.dispatchEvent(new f.w.StorageEvent('storage',{key}));
  await f.expire();assert.equal(f.toast(),null);
 }finally{f.close();}
});

test('every non-reading counter increments visibly and silently, including below the first level',async()=>{
 const f=await fixture();try{
  f.gesture();await settle();const editor=f.w.document.getElementById('answer');editor.focus();
  for(const id of ids.filter(id=>id!=='reading')){
   f.values[id]=1;await f.refresh();const card=f.toast();
   assert.equal(card.dataset.achievement,id);assert.equal(card.dataset.notice,'progress');assert.match(card.querySelector('.ba-award-title').textContent,/\+1 /);
   assert.match(card.textContent,/累计 1 /);assert.match(card.textContent,/距 Lv.1 还差 /);assert.equal(card.querySelector('[role=progressbar]').getAttribute('aria-valuenow'),'1');
   assert.equal(card.querySelector('.ba-award-sound'),null);assert.equal(f.counts.tones,0);assert.deepEqual(f.companion,[]);assert.equal(f.w.document.activeElement,editor);
   await f.expire();assert.equal(f.toast(),null);await f.refresh();assert.equal(f.toast(),null);
  }
 }finally{f.close();}
});

test('two hours yield exactly twelve reading notices; only the twelfth plays an upgrade chime',async()=>{
 const f=await fixture();try{
  f.gesture();await settle();let progress=0,upgrades=0;
  for(let interval=1;interval<=12;interval++){
   f.values.reading=interval*600-1;await f.refresh();assert.equal(f.toast(),null,'one second before each boundary');
   f.values.reading=interval*600+3;await f.refresh();const card=f.toast();assert.ok(card);
   if(interval<12){progress++;assert.equal(card.dataset.notice,'progress');assert.match(card.textContent,/reading · \+10 分钟/);assert.equal(f.counts.tones,0);assert.equal(f.companion.length,0);}
   else{upgrades++;assert.equal(card.dataset.notice,'upgrade');assert.match(card.textContent,/reading · Lv.1/);assert.match(card.textContent,/累计 2 小时/);assert.equal(card.querySelector('[role=progressbar]'),null);assert.equal(f.counts.tones,4);assert.equal(f.companion.length,1);}
   await f.expire();assert.equal(f.toast(),null);await f.refresh();assert.equal(f.toast(),null,'no duplicate from the same boundary');
  }
  assert.deepEqual([progress,upgrades],[11,1]);
  f.values.reading=7802;await f.refresh();assert.equal(f.toast().dataset.notice,'progress');assert.match(f.toast().textContent,/累计 2 小时 10 分钟/);assert.equal(f.counts.tones,4);
 }finally{f.close();}
});

test('multiple completed answers between polls each get one notice and the threshold has no duplicate silent card',async()=>{
 const f=await fixture();try{
  f.gesture();await settle();f.values.correct=11;await f.refresh();const shown=[];
  for(let count=1;count<=11;count++){
   const card=f.toast();assert.ok(card);assert.match(card.textContent,new RegExp('累计 '+count+' 次'));shown.push(card.dataset.notice);
   if(count===10){assert.match(card.textContent,/Lv.1/);assert.equal(f.counts.tones,4);}else assert.equal(card.dataset.notice,'progress');
   await f.expire();
  }
  assert.equal(f.toast(),null);assert.equal(shown.filter(t=>t==='upgrade').length,1);assert.equal(f.counts.tones,4);assert.equal(f.companion.length,1);
 }finally{f.close();}
});

test('legacy migration seeds existing progress without replaying it, while preserving pending upgrades',async()=>{
 const old=Object.fromEntries(ids.map(id=>[id,0]));old.notes=2;
 const f=await fixture({saved:old,values:{notes:27,reading:1199,correct:10}});try{
  assert.equal(f.toast().dataset.achievement,'correct');assert.equal(f.toast().dataset.notice,'upgrade');await f.expire();assert.equal(f.toast(),null);
  f.values.notes=28;await f.refresh();assert.equal(f.toast().dataset.notice,'progress');assert.match(f.toast().textContent,/累计 28 次/);await f.expire();
  f.values.reading=1202;await f.refresh();assert.match(f.toast().textContent,/累计 20 分钟/);
 }finally{f.close();}
});

test('acknowledged progress survives reload and a queued increment acknowledged in another tab is skipped',async()=>{
 const f=await fixture();let saved,progressSaved,values;
 try{
  f.values.sections=1;f.values.notes=1;await f.refresh();assert.equal(f.toast().dataset.achievement,'sections');
  const external=JSON.parse(f.w.localStorage.getItem(progressKey));external.units.notes=1;
  f.w.localStorage.setItem(progressKey,JSON.stringify(external));f.w.dispatchEvent(new f.w.StorageEvent('storage',{key:progressKey}));
  await f.expire();assert.equal(f.toast(),null);await f.refresh();assert.equal(f.toast(),null);
  saved=JSON.parse(f.w.localStorage.getItem(key));progressSaved=JSON.parse(f.w.localStorage.getItem(progressKey));values={...f.values};
 }finally{f.close();}
 const reopened=await fixture({saved,progressSaved,values});try{
  assert.equal(reopened.toast(),null);reopened.values.notes=2;await reopened.refresh();assert.match(reopened.toast().textContent,/累计 2 次/);
 }finally{reopened.close();}
});

test('welcome and background defer ordinary progress without adding any sound or companion speech',async()=>{
 const f=await fixture();try{
  f.gesture();await settle();f.w.BookWelcome={active:true};f.values.notes=1;await f.refresh();assert.equal(f.toast(),null);
  f.w.BookWelcome.active=false;f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:welcome',{detail:{active:false}}));assert.equal(f.toast().dataset.notice,'progress');
  await f.expire();await f.focus(false);f.values.notes=2;await f.refresh();assert.equal(f.toast(),null);
  await f.focus(true);assert.match(f.toast().textContent,/累计 2 次/);assert.equal(f.counts.tones,0);assert.deepEqual(f.companion,[]);
 }finally{f.close();}
});


test('source-length progress has a fresh identity independent of old section counts',async()=>{
 const saved=Object.fromEntries(ids.map(id=>[id,0]));saved.sections=100;
 const progressSaved={levels:{...saved},units:{sections:1000}};
 const f=await fixture({saved,progressSaved,metric:'source-length-v1',values:{sections:.8}});
 try{
  assert.equal(f.toast(),null);f.values.sections=.99;await f.refresh();assert.equal(f.toast(),null);
  f.values.sections=1;await f.refresh();assert.match(f.toast().textContent,/sections · \+1 单元/);assert.equal(f.counts.tones,0);
  assert.equal(JSON.parse(f.w.localStorage.getItem(progressKey)).units['sections:source-length-v1'],1);
 }finally{f.close();}
 const next=await fixture({saved,progressSaved,metric:'source-length-v1',values:{sections:9.99}});
 try{next.gesture();next.values.sections=10;await next.refresh();assert.match(next.toast().textContent,/sections · Lv.1/);assert.equal(next.counts.tones,4);}finally{next.close();}
});
