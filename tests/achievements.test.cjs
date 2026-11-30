const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const read=name=>fs.readFileSync(path.join(__dirname,'../app/',name),'utf8');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
async function tracker({focused=true,visible=true,hostManaged=false}={}){
 const dom=new JSDOM('<main><h1 id="chapter">章</h1><h2 id="one">第一节</h2><p>正文</p><section class="ba-notebook"><h2>习题</h2></section><h2 id="two">第二节</h2></main><p id="ba-achievement-meter"></p><script id="book-assistant-context">{"book":"sample","chapter":"a.html"}</script>',{url:'http://reader.test/b/sample/a.html',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,calls=[],timers=[],epoch=1789650000;let ms=0,fail=false,hold=null;
 w.performance.now=()=>ms;w.document.hasFocus=()=>focused;
 if(hostManaged)w.BookAssistantHost={active:true,managesFocusTime:true};
 Object.defineProperty(w.document,'visibilityState',{get:()=>visible?'visible':'hidden'});
 w.setInterval=(fn,delay)=>{timers.push({fn,delay});return timers.length;};w.setTimeout=()=>1;
 w.fetch=async(url,options={})=>{
  const body=options.body?JSON.parse(options.body):null;calls.push({url,body});
  if(url.endsWith('/progress'))return{ok:true,json:async()=>({server_time:epoch,sections:[{id:'one',dom_id:'one',heading_index:1,title:'第一节',completed:false},{id:'two',dom_id:'two',heading_index:2,title:'第二节',completed:true}]})};
  if(url.endsWith('/focus')){if(hold)await hold;if(fail)throw Error('offline');}
  return{ok:true,json:async()=>({completed:true})};
 };
 w.eval(read('achievement-tracker.js'));await settle();
 return{w,calls,close:()=>dom.window.close(),async tick(n=1){for(let i=0;i<n;i++){ms+=1000;timers.find(t=>t.delay===1000).fn();}await settle();},
 async flush(){timers.find(t=>t.delay===10000).fn();await settle();},
 async focus(value){focused=value;w.dispatchEvent(new w.Event(value?'focus':'blur'));await settle();},
 async visibility(value){visible=value;w.document.dispatchEvent(new w.Event('visibilitychange'));await settle();},
 async jump(n){ms+=n;timers.find(t=>t.delay===1000).fn();await settle();},
 setFail(v){fail=v;},setHold(p){hold=p;},epoch};
}
const intervals=f=>f.calls.filter(c=>c.url.endsWith('/focus')).flatMap(c=>c.body.intervals);
const seconds=f=>intervals(f).reduce((n,i)=>n+i.end-i.start,0);
test('VS Code managed time leaves the embedded book timer to its host',async()=>{
 const f=await tracker({hostManaged:true});try{
  assert.equal(f.calls.length,0);assert.match(f.w.document.getElementById('ba-achievement-meter').textContent,/VS Code 窗口统一统计/);
  await f.focus(false);await f.focus(true);assert.equal(f.calls.length,0);
 }finally{f.close();}
});
test('VS Code host focus gates reading time even when the embedded document retains focus',async()=>{
 const f=await tracker();try{
  await f.tick(3);
  f.w.BookAssistantHost={active:false};f.w.dispatchEvent(new f.w.Event('book-assistant-host-focus'));await settle();
  await f.tick(12);await f.flush();assert.equal(seconds(f),3);
  f.w.BookAssistantHost.active=true;f.w.dispatchEvent(new f.w.Event('book-assistant-host-focus'));
  await f.tick(2);await f.flush();assert.equal(seconds(f),5);
 }finally{f.close();}
});
test('book pages never accrue background time; blur, hidden, sleep and BFCache pause',async()=>{
 const f=await tracker({focused:false});
 try{
  await f.tick(10);await f.flush();assert.equal(seconds(f),0);
  await f.focus(true);await f.tick(4);await f.focus(false);assert.equal(seconds(f),4);
  await f.tick(20);await f.focus(true);await f.tick(3);await f.visibility(false);assert.equal(seconds(f),7);
  await f.tick(10);await f.visibility(true);await f.jump(60000);await f.tick(2);await f.flush();assert.equal(seconds(f),9);
  f.w.dispatchEvent(new f.w.Event('pagehide'));await f.tick(5);f.w.dispatchEvent(new f.w.Event('pageshow'));await f.tick(1);await f.flush();assert.equal(seconds(f),10);
 }finally{f.close();}
});
test('retries preserve original interval identity and concurrent pagehide keeps tail',async()=>{
 const f=await tracker();
 try{
  await f.tick(3);f.setFail(true);await f.flush();const first=intervals(f)[0];f.setFail(false);await f.flush();assert.deepEqual(intervals(f)[1],first);
  let release;f.setHold(new Promise(r=>release=r));await f.tick(2);await f.flush();
  await f.tick(1);await f.focus(false);release();await settle();
  assert.equal(intervals(f).at(-1).end-intervals(f).at(-1).start,1);
 }finally{f.close();}
});
test('source length replaces manual section confirmation without modifying original heading text',async()=>{
 const f=await tracker();try{assert.equal(f.w.document.querySelectorAll('.ba-section-confirm').length,0);assert.equal(f.w.document.getElementById('one').textContent,'第一节');assert.ok(f.calls.every(c=>!c.url.includes('/sections')));}finally{f.close();}
});

test('five seconds of delayed tick tolerated, long suspended interval not charged',async()=>{
 const f=await tracker();
 try{await f.jump(5000);await f.jump(300000);await f.tick();await f.flush();assert.equal(seconds(f),1);/* Old unsent interval expired. */}
 finally{f.close();}
});
test('medals progress smoothly through ordered rarities, then keep the highest appearance as levels grow',()=>{
 const dom=new JSDOM('',{runScripts:'outside-only'}),w=dom.window;
 try{
  w.eval(read('achievement-medals.js'));
  const a=w.BookMedals.render('correct',1),b=w.BookMedals.render('correct',1001),cap=w.BookMedals.render('correct',30);
  assert.notEqual(a,b);assert.match(b,/LV 1001/);assert.match(w.BookMedals.material(1001),/炫彩 · 最高稀有度/);
  const appearance=svg=>svg.replace(/medal-\d+/g,'medal-id').replace(/等级 \d+/g,'等级 X').replace(/LV \d+/g,'LV X');
  for(const level of [31,32,35,36,50,51,1001])assert.equal(appearance(w.BookMedals.render('correct',level)),appearance(cap),'highest rarity remains fixed at '+level);
  assert.deepEqual([1,5,10,15,20,25,30].map(level=>w.BookMedals.material(level).split(' · ')[0]),['普通','精良','稀有','史诗','传说','神话','炫彩']);
  assert.equal(w.BookMedals.material(0),'等待点亮');
  for(const [i,start] of [5,10,15,20,25,30].entries()){const names=['普通','精良','稀有','史诗','传说','神话','炫彩'];assert.equal(w.BookMedals.material(start-1).split(' · ')[0],names[i]);assert.equal(w.BookMedals.material(start).split(' · ')[0],names[i+1]);}
  const shades=Array.from({length:30},(_,i)=>w.BookMedals.render('correct',i+1).match(/<stop offset="0" stop-color="(#[0-9a-f]+)"/)[1]);
  assert.equal(new Set(shades).size,30);
  for(let i=1;i<shades.length;i++)for(const offset of [1,3,5])assert.ok(Math.abs(parseInt(shades[i].slice(offset,offset+2),16)-parseInt(shades[i-1].slice(offset,offset+2),16))<=25,'no color jump at '+(i+1));
  const box=w.document.createElement('div');box.innerHTML=a+b;const ids=[...box.querySelectorAll('[id]')].map(n=>n.id);assert.equal(new Set(ids).size,ids.length);
  const spectrum=[...box.querySelectorAll('svg')[1].querySelectorAll('linearGradient')[0].querySelectorAll('stop')].map(n=>n.getAttribute('stop-color'));
  assert.equal(new Set(spectrum).size,5);
  assert.doesNotMatch(b,/NaN|Infinity/);assert.equal(box.querySelectorAll('svg').length,2);
 }finally{w.close();}
});
test('gallery only sounds on user interaction, mute persists, preview never awards',async()=>{
 const dom=new JSDOM(read('achievements.html'),{url:'http://reader.test/achievements',runScripts:'outside-only'}),w=dom.window;
 let contexts=0,tones=0,posts=0;
 w.AudioContext=class{constructor(){contexts++;this.currentTime=0;}async resume(){}async suspend(){}createOscillator(){return{frequency:{},connect(){},start(){tones++;},stop(){},disconnect(){}};}createGain(){return{gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){},disconnect(){}};}};
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
 w.fetch=async(u,o={})=>{if(o.method==='POST')posts++;return{ok:true,json:async()=>({user_level:15,series:['reading','sections','days','notes','submitted','correct'].map((id,i)=>({id,name:id,subtitle:'学习',value:i*10,unit:'次',level:i,step:10,next_target:(i+1)*10,fraction:.5,rule:'规则'})),recent:[],days:[],timezone:'Asia/Shanghai'})};};
 try{
  w.eval(read('achievement-medals.js'));w.eval(read('achievement-gallery.js'));await settle();
  assert.equal(w.document.querySelectorAll('.medal-card').length,6);assert.equal(contexts,0);
  assert.equal(w.document.getElementById('total-level').textContent,'Lv.15');
  assert.deepEqual([...w.document.querySelectorAll('#rarity-scale li span')].map(n=>n.textContent),['普通','精良','稀有','史诗','传说','神话','炫彩']);
  w.document.querySelector('.preview').click();await settle();assert.equal(contexts,1);assert.equal(tones,5);assert.match(w.document.getElementById('show-caption').textContent,/未获得/);
  w.document.getElementById('sound').click();w.document.getElementById('show-next').click();await settle();
  assert.equal(tones,5);assert.equal(w.localStorage.getItem('book-assistant:achievement-sound'),'off');assert.equal(posts,0);
  w.localStorage.setItem('book-assistant:achievement-sound','on');w.dispatchEvent(new w.StorageEvent('storage',{key:'book-assistant:achievement-sound'}));assert.match(w.document.getElementById('sound').textContent,/音效开启/);
  w.localStorage.setItem('book-assistant:achievement-sound','off');w.dispatchEvent(new w.StorageEvent('storage',{key:'book-assistant:achievement-sound'}));w.document.getElementById('show-next').click();await settle();assert.equal(tones,5);
  w.document.getElementById('show-close').click();assert.equal(w.document.getElementById('showcase').open,false);
 }finally{w.close();}
});
