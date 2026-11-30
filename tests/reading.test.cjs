const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'../app');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
async function fixture({saved=null,hash='',offline=false,hidden=false,cachedPrefs=null,pending=false}={}){
 const panel=fs.readFileSync(path.join(root,'panel.html'),'utf8');
 const dom=new JSDOM(`<main><h1 id="heading">本章</h1>${Array.from({length:10},(_,i)=>`<p id="p${i}">正文段落 ${i}</p>`).join('')}<aside class="ba-discussion"><p>讨论板不计入</p></aside></main>${panel}<script id="book-assistant-context" type="application/json">{"book":"sample","bookTitle":"测试书","chapter":"a.html"}</script>`,{url:'http://reader.test/b/sample/a.html'+hash,runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,calls=[],timers=new Map();let clock=0,scroll=0,restores=0,serverPrefs={font_size:20,assistant_font_size:16};
 Object.defineProperty(w.document,'visibilityState',{get:()=>hidden?'hidden':'visible',configurable:true});w.innerHeight=600;
 w.setTimeout=(f,delay)=>{timers.set(++clock,{f,delay});return clock;};w.clearTimeout=id=>timers.delete(id);w.setInterval=()=>0;w.requestAnimationFrame=f=>{f();return 0;};
 [...w.document.querySelectorAll('main h1,main p')].forEach((n,i)=>{n.getBoundingClientRect=()=>({top:150+i*200-scroll,bottom:350+i*200-scroll,height:200});n.scrollIntoView=()=>{scroll+=n.getBoundingClientRect().top;restores++;};});
 w.scrollBy=opts=>{scroll+=opts.top||0;};
 Object.defineProperty(w,'scrollY',{get:()=>scroll});
 if(saved)w.localStorage.setItem('book-assistant:reading:position:sample',JSON.stringify(saved));
 if(cachedPrefs)w.localStorage.setItem('book-assistant:reading:settings:v1',JSON.stringify(cachedPrefs));
 if(pending)w.localStorage.setItem('book-assistant:reading:settings:v1:pending','true');
 w.fetch=async(url,opts={})=>{calls.push({url,opts,body:opts.body?JSON.parse(opts.body):null});if(offline)throw Error('offline');
  const data=url.includes('/state?')?{settings:serverPrefs,position:saved,outline:{chapter_index:1,chapter_count:4,outline_complete:true}}:url.endsWith('/history')?[{book:'sample',book_title:'<img src=x>',chapter:'a.html',title:'<script>x</script>',percent:35,observed_at:10}]:opts.body?{...JSON.parse(opts.body),percent:40}:url.endsWith('/settings')?serverPrefs:{};
  return {ok:true,json:async()=>data};};
 w.eval(fs.readFileSync(path.join(root,'reading.js'),'utf8'));await settle();
 const advance=async delay=>{for(const[id,t]of [...timers])if(t.delay===delay){timers.delete(id);t.f();}await settle();};
 return {w,dom,calls,timers,advance,$:id=>w.document.getElementById('ba-'+id),scroll:v=>{scroll=v;w.document.dispatchEvent(new w.Event('scroll'));},setPrefs:value=>{serverPrefs=value;},restores:()=>restores,close:()=>w.close()};
}

function expandedBoard(f,kind){
 const w=f.w,node=w.document.createElement(kind==='discussion'?'details':'section');
 node.className='ba-'+kind;node.dataset.readAloud='ignore';node.open=true;
 node.innerHTML='<p class="board-text">这里是展开的板块内容，不属于书籍原文</p>';
 w.document.getElementById('p4').before(node);
 const size=()=>Number(w.document.getElementById('ba-reading-font-style').textContent.match(/main\{font-size:(\d+)px/)?.[1]||20);
 const height=()=>1800*size()/20;
 node.getBoundingClientRect=()=>({top:1150-w.scrollY,bottom:1150+height()-w.scrollY,height:height()});
 const content=node.firstElementChild;
 content.getBoundingClientRect=()=>({top:1170-w.scrollY,bottom:1130+height()-w.scrollY,height:height()-40});
 for(let i=4;i<10;i++)w.document.getElementById('p'+i).getBoundingClientRect=()=>({top:350+i*200+height()-w.scrollY,bottom:550+i*200+height()-w.scrollY,height:200});
 f.scroll(1400);
 return {node,content};
}

for(const kind of ['notebook','discussion']){
 test('returning to an expanded '+kind+' with unchanged preferences never scrolls or rewrites fonts',async()=>{
  const f=await fixture();try{
   const {node}=expandedBoard(f,kind),position=f.w.scrollY;
   const style=f.w.document.getElementById('ba-reading-font-style'),changes=[];
   const observer=new f.w.MutationObserver(rows=>changes.push(...rows));observer.observe(style,{childList:true});
   for(let i=0;i<3;i++){
    f.w.dispatchEvent(new f.w.Event('blur'));f.w.dispatchEvent(new f.w.Event('focus'));
    node.dispatchEvent(new f.w.Event('pointerdown',{bubbles:true}));await settle();
    assert.equal(f.w.scrollY,position);assert.equal(f.restores(),0);
   }
   f.w.dispatchEvent(new f.w.StorageEvent('storage',{key:'book-assistant:reading:settings:v1'}));await settle();
   assert.equal(f.w.scrollY,position);assert.equal(changes.length,0);observer.disconnect();
   await f.advance(1000);assert.ok(f.calls.filter(c=>c.url.endsWith('/position')).every(c=>!c.body.quote.includes('板块内容')));
  }finally{f.close();}
 });
 test('a real font change preserves the visible '+kind+' content instead of restoring the next book paragraph',async()=>{
  const f=await fixture();try{
   const {node,content}=expandedBoard(f,kind),before=content.getBoundingClientRect();
   const offset=(120-before.top)/before.height;
   f.setPrefs({font_size:24,assistant_font_size:16});f.w.dispatchEvent(new f.w.Event('focus'));await settle();
   const after=content.getBoundingClientRect();assert.ok(Math.abs((120-after.top)/after.height-offset)<.00001);
   assert.equal(f.restores(),0);assert.equal(node.open,true);
   const position=f.w.scrollY;f.w.dispatchEvent(new f.w.Event('focus'));await settle();assert.equal(f.w.scrollY,position);
  }finally{f.close();}
 });
 test('interacting with '+kind+' cancels delayed resume and queued font correction',async()=>{
  const saved={book:'sample',chapter:'a.html',block_id:'p4',index:5,quote:'正文段落 4',offset:.4,page_fraction:.5,observed_at:10};
  const f=await fixture({saved});try{
   const {node}=expandedBoard(f,kind),resumes=f.restores(),position=f.w.scrollY;
   node.dispatchEvent(new f.w.Event('pointerdown',{bubbles:true}));
   await f.advance(250);await f.advance(1000);assert.equal(f.w.scrollY,position);assert.equal(f.restores(),resumes);
   const frames=[];f.w.requestAnimationFrame=fn=>{frames.push(fn);return frames.length;};
   f.setPrefs({font_size:24,assistant_font_size:16});f.w.dispatchEvent(new f.w.Event('focus'));await settle();assert.equal(frames.length,1);
   node.dispatchEvent(new f.w.Event('wheel',{bubbles:true}));f.scroll(1500);
   frames.forEach(fn=>fn());assert.equal(f.w.scrollY,1500);assert.equal(f.restores(),resumes);
  }finally{f.close();}
 });
}
test('book applies server fonts and cross-page preference changes without settings controls',async()=>{
 const f=await fixture();try{assert.equal(f.$('font-size'),null);assert.match(f.w.document.getElementById('ba-reading-font-style').textContent,/20px/);f.w.localStorage.setItem('book-assistant:reading:settings:v1',JSON.stringify({font_size:24}));f.w.dispatchEvent(new f.w.StorageEvent('storage',{key:'book-assistant:reading:settings:v1'}));assert.match(f.w.document.getElementById('ba-reading-font-style').textContent,/24px/);assert.equal(f.calls.filter(x=>x.url.endsWith('/settings')&&x.opts.method==='POST').length,0);}finally{f.close();}
});
test('scroll position excludes discussion boards and saves whole-book metadata locally',async()=>{
 const f=await fixture();try{f.scroll(900);await f.advance(1000);const r=f.calls.find(x=>x.url.endsWith('/position'));assert.ok(r);assert.equal(r.body.chapter,'a.html');assert.ok(!r.body.quote.includes('讨论板'));assert.ok(r.body.page_fraction>0&&r.body.page_fraction<1);assert.match(f.$('reading-current').textContent,/全书位置/);}finally{f.close();}
});
test('resume restores a paragraph but explicit section links retain their target',async()=>{
 const saved={book:'sample',chapter:'a.html',block_id:'p4',index:5,quote:'正文段落 4',offset:.4,page_fraction:.5,observed_at:10};
 const f=await fixture({saved,hash:'#ba-resume'});try{assert.ok(f.restores()>0);assert.equal(f.w.location.hash,'');}finally{f.close();}
 const g=await fixture({saved,hash:'#heading'});try{assert.equal(g.restores(),0);assert.equal(g.w.location.hash,'#heading');}finally{g.close();}
});
test('an inactive tab does not overwrite history merely because it loaded',async()=>{
 const f=await fixture({hidden:true});try{await f.advance(1800);f.scroll(500);await f.advance(1000);assert.equal(f.calls.filter(x=>x.url.endsWith('/position')).length,0);}finally{f.close();}
});
test('offline reading retains the latest position and pending font changes',async()=>{
 const f=await fixture({offline:true,cachedPrefs:{font_size:25},pending:true});try{assert.match(f.w.document.getElementById('ba-reading-font-style').textContent,/25px/);f.scroll(700);await f.advance(1000);const saved=JSON.parse(f.w.localStorage.getItem('book-assistant:reading:position:sample'));assert.ok(saved.page_fraction>0);assert.match(f.$('reading-save-status').textContent,/暂存/);}finally{f.close();}
});
test('history uses safe text and resume URLs; settings link opens its own page',async()=>{
 const f=await fixture();try{assert.equal(f.$('settings-open').getAttribute('href'),'/settings');assert.equal(f.$('tab-history').textContent,'历史');f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:feature',{detail:{feature:'history',open:true}}));await settle();assert.equal(f.$('reading-history-list').querySelector('img'),null);assert.match(f.$('reading-history-list').textContent,/<img/);assert.equal(f.$('reading-history-list').querySelector('a').getAttribute('href'),'/b/sample/a.html#ba-resume');}finally{f.close();}
});
test('pagehide flushes an unsent position using keepalive',async()=>{
 const f=await fixture();try{f.scroll(750);f.w.dispatchEvent(new f.w.Event('pagehide'));await settle();assert.equal(f.calls.find(x=>x.url.endsWith('/position')).opts.keepalive,true);}finally{f.close();}
});
