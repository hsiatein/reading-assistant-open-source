const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const read=name=>fs.readFileSync('app/'+name,'utf8');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
async function fixture({offline=false,pending=false,legacyOrder}={}){
 const dom=new JSDOM(read('settings.html'),{url:'http://reader.test/settings',runScripts:'outside-only'}),w=dom.window,calls=[],timers=[];
 let server={font_size:20,assistant_font_size:16};
 if(legacyOrder)w.localStorage.setItem('book-assistant:formula-order:v1',legacyOrder);
 w.setTimeout=f=>{timers.push(f);return timers.length;};w.clearTimeout=()=>{};w.setInterval=()=>0;
 if(pending){w.localStorage.setItem('book-assistant:reading:settings:v1',JSON.stringify({font_size:25}));w.localStorage.setItem('book-assistant:reading:settings:v1:pending','true');}
 w.fetch=async(url,opts={})=>{const body=opts.body?JSON.parse(opts.body):null;calls.push({url,opts,body});if(offline)throw Error('offline');if(body)server=body;return {ok:true,json:async()=>({...server})};};
 w.eval(read('settings.js'));await settle();
 return {w,calls,$:name=>w.document.getElementById('ba-'+name),async flush(){for(const f of timers.splice(0))f();await settle();},reconnect(){offline=false;w.dispatchEvent(new w.Event('online'));},close:()=>w.close()};
}
test('font edits, live preview and reset persist without recording reading activity',async()=>{
 const f=await fixture();try{
  assert.equal(f.$('font-size').value,'20');f.$('font-size').value=24;f.$('font-size').dispatchEvent(new f.w.Event('input'));await f.flush();
  const saved=f.calls.find(c=>c.body);assert.equal(saved.body.font_size,24);assert.equal(saved.opts.headers['X-Book-Assistant'],'1');
  assert.equal(f.w.document.getElementById('appearance').style.getPropertyValue('--preview-book-size'),'24px');
  assert.equal(f.$('search-engine').value,'google');f.$('search-engine').value='bing';f.$('search-engine').dispatchEvent(new f.w.Event('change'));await f.flush();
  assert.equal(f.calls.at(-1).body.search_engine,'bing');assert.equal(f.calls.at(-1).body.font_size,24);
  assert.equal(f.$('formula-order').value,'typst');f.$('formula-order').value='latex';f.$('formula-order').dispatchEvent(new f.w.Event('change'));await f.flush();
  assert.equal(f.calls.at(-1).body.formula_order,'latex');assert.equal(f.calls.at(-1).body.search_engine,'bing');
  f.$('font-reset').click();await f.flush();assert.equal(f.calls.at(-1).body.font_size,null);
  assert.equal(f.calls.at(-1).body.search_engine,'bing');
  assert.equal(f.calls.at(-1).body.formula_order,'latex');
  assert.ok(f.calls.every(c=>c.url==='/_assist/reading/settings'));
 }finally{f.close();}
});
test('navigation flushes latest settings with keepalive and retains legacy OCR order',async()=>{
 const f=await fixture({legacyOrder:'latex'});try{assert.equal(f.$('formula-order').value,'latex');f.$('reply-size').value=19;f.$('reply-size').dispatchEvent(new f.w.Event('input'));f.w.dispatchEvent(new f.w.Event('pagehide'));await settle();
  assert.equal(f.calls.at(-1).body.assistant_font_size,19);assert.equal(f.calls.at(-1).opts.keepalive,true);
  assert.equal(f.calls.at(-1).body.formula_order,'latex');
 }finally{f.close();}
});
test('offline pending font edits survive page reload and reconnect',async()=>{
 const f=await fixture({pending:true,offline:true});try{assert.equal(f.$('font-size').value,'25');f.reconnect();await settle();assert.equal(f.calls.at(-1).body.font_size,25);assert.equal(f.w.localStorage.getItem('book-assistant:reading:settings:v1:pending'),'false');}finally{f.close();}
});
test('settings are separate from history; all peer links share their visual class',()=>{
 for(const name of ['panel.html','settings.html','achievements.html']){
  const dom=new JSDOM(read(name)),d=dom.window.document;
  const links=[...d.querySelectorAll('.ba-site-nav a.ba-site-link')];assert.deepEqual(links.map(a=>a.getAttribute('href')),['/','/achievements','/settings']);
  if(name==='panel.html'){assert.equal(d.querySelector('#ba-feature-settings'),null);assert.equal(d.querySelector('#ba-ai-settings'),null);assert.equal(d.querySelector('#ba-tab-history').textContent,'历史');}
  if(name==='settings.html'){assert.equal(d.querySelector('#book-assistant-context'),null);assert.equal(d.querySelector('#ba-reading-history-list'),null);assert.ok(d.querySelector('#ai-features'));assert.equal(d.querySelector('#ba-ai-settings').open,false);}
  dom.window.close();
 }
});
