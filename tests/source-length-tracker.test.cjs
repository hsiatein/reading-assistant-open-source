const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
const ids=['a','b','c'].map(x=>x.repeat(24)+'-1'),revision='d'.repeat(64);
async function fixture({focused=true,visible=true,seen=[],cached=[],io=false}={}){
 const html='<main>'+ids.map((id,i)=>'<p data-ba-source="'+id+'" data-ba-length="100" id="p'+i+'">原始内容</p>').join('')+'<section class="ba-notebook"><p data-ba-source="foreign" data-ba-length="99999">作答</p></section></main><p id="ba-achievement-meter"></p><script id="book-assistant-context">'+JSON.stringify({book:'sample',chapter:'a.html',sourceExtentRevision:revision})+'</script>';
 const dom=new JSDOM(html,{url:'http://reader.test/b/sample/a.html',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,calls=[],timers=[],rects=[{top:0,height:200},{top:500,height:200},{top:1000,height:200}];
 let fail=false,hold=null,stale=false,intersection=null;
 w.innerHeight=100;w.innerWidth=800;w.document.hasFocus=()=>focused;Object.defineProperty(w.document,'visibilityState',{get:()=>visible?'visible':'hidden'});
 w.setInterval=(fn,delay)=>{timers.push({fn,delay});return 1;};w.setTimeout=()=>1;
 if(io)w.IntersectionObserver=class{constructor(fn){intersection=fn;}observe(node){intersection([{target:node,isIntersecting:node.id==='p0'}]);}};
 ids.forEach((id,i)=>{const node=w.document.getElementById('p'+i);node.getClientRects=()=>rects[i].hidden?[]:[node.getBoundingClientRect()];node.getBoundingClientRect=()=>({...rects[i],bottom:rects[i].top+rects[i].height,width:700,left:0,right:700});});
 const storage='book-assistant:source-length:v1:'+JSON.stringify(['sample','a.html',revision]);if(cached.length)w.localStorage.setItem(storage,JSON.stringify(cached));
 w.fetch=async(url,options={})=>{calls.push({url,options,body:options.body?JSON.parse(options.body):null});
  if(!options.method)return{ok:true,json:async()=>({revision,unit_characters:100,total:300,blocks:ids.map(id=>({id,length:100})),seen})};
  if(hold)await hold;if(fail)throw Error('offline');if(stale)return{ok:false,status:409};return{ok:true,json:async()=>({new_units:0,units:1})};};
 w.eval(fs.readFileSync('app/source-length-tracker.js','utf8'));await settle();
 return {w,calls,rects,storage,async sample(){timers.find(t=>t.delay===500).fn();await settle();},async flush(){timers.find(t=>t.delay===10000).fn();await settle();},focus:v=>focused=v,visible:v=>visible=v,fail:v=>fail=v,hold:p=>hold=p,stale:()=>stale=true,
 intersect:(i,on)=>intersection([{target:w.document.getElementById('p'+i),isIntersecting:on}]),close:()=>w.close()};
}
const posts=f=>f.calls.filter(c=>c.body);
test('VS Code background book does not accumulate newly exposed original content',async()=>{
 const f=await fixture({focused:false});try{
  f.w.BookAssistantHost={active:false};f.focus(true);await f.sample();await f.flush();assert.equal(posts(f).length,0);
  f.w.BookAssistantHost.active=true;f.w.dispatchEvent(new f.w.Event('book-assistant-host-focus'));await settle();await f.flush();assert.equal(posts(f).length,1);
  f.w.BookAssistantHost.active=false;f.rects[0].top=-100;await f.sample();await f.flush();assert.equal(posts(f).length,1);
 }finally{f.close();}
});
test('partial source coverage is unioned; jumping past text and inserting huge boards never award skipped gaps',async()=>{
 const f=await fixture();try{
  await f.flush();assert.deepEqual(posts(f)[0].body.ranges,[{block:ids[0],start:0,end:50}]);
  await f.sample();await f.flush();assert.equal(posts(f).length,1);
  f.rects[0].top=-100;await f.sample();await f.flush();assert.deepEqual(posts(f)[1].body.ranges,[{block:ids[0],start:50,end:100}]);
  const board=f.w.document.createElement('section');board.className='ba-discussion';board.style.height='99999px';board.textContent='笔记'.repeat(5000);f.w.document.getElementById('p0').after(board);
  f.rects[0].top=-200;f.rects[1].top=-500;f.rects[2].top=0;f.rects[2].height=100;await f.sample();await f.flush();
  assert.deepEqual(posts(f).at(-1).body.ranges,[{block:ids[2],start:0,end:100}]);assert.ok(posts(f).every(p=>!p.body.ranges.some(r=>r.block===ids[1]||r.block==='foreign')));
  f.rects[2].height=200;await f.sample();await f.flush();assert.equal(posts(f).length,3);
 }finally{f.close();}
});
test('background, closed/hidden content and welcome do not count; returning to an acknowledged page never repeats',async()=>{
 const f=await fixture({focused:false,seen:[{block:ids[0],start:0,end:100}]});try{
  await f.sample();await f.flush();assert.equal(posts(f).length,0);
  f.focus(true);f.rects[0].top=-200;f.rects[1].top=0;f.rects[1].hidden=true;await f.sample();await f.flush();assert.equal(posts(f).length,0);
  f.rects[1].hidden=false;f.visible(false);await f.sample();await f.flush();assert.equal(posts(f).length,0);
  f.visible(true);f.w.BookWelcome={active:true};await f.sample();await f.flush();assert.equal(posts(f).length,0);
  f.w.BookWelcome.active=false;await f.sample();await f.flush();assert.equal(posts(f).length,1);
 }finally{f.close();}
});
test('failed delivery survives reload, in-flight new coverage is preserved, and stale source versions stop recording',async()=>{
 const f=await fixture();try{
  f.fail(true);await f.flush();const cached=JSON.parse(f.w.localStorage.getItem(f.storage));assert.equal(cached[0].end,50);
  const restored=await fixture({focused:false,cached});try{await restored.flush();assert.deepEqual(posts(restored)[0].body.ranges,cached);}finally{restored.close();}
  f.fail(false);let release;f.hold(new Promise(r=>release=r));await f.flush();f.rects[0].top=-100;await f.sample();f.w.dispatchEvent(new f.w.Event('pagehide'));await settle();release();await settle();
  const remaining=JSON.parse(f.w.localStorage.getItem(f.storage));assert.deepEqual(remaining,[{block:ids[0],start:50,end:100}]);
  f.hold(null);f.stale();await f.flush();assert.match(f.w.document.getElementById('ba-source-meter').textContent,/版本已变化/);const before=posts(f).length;await f.flush();assert.equal(posts(f).length,before);
 }finally{f.close();}
});
test('intersection observation limits sampling to the actual viewport candidates',async()=>{
 const f=await fixture({io:true});try{
  f.rects[1].top=0;await f.sample();await f.flush();assert.equal(posts(f)[0].body.ranges.length,1);
  f.intersect(0,false);f.intersect(1,true);await f.sample();await f.flush();assert.equal(posts(f).at(-1).body.ranges[0].block,ids[1]);
 }finally{f.close();}
});
