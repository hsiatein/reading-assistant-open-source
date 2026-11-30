const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
test('frame runtime catches caught console errors, rejected promises, CSP and resource failures',()=>{
 const dom=new JSDOM('',{url:'http://reader.test',runScripts:'outside-only'}),w=dom.window,events=[];
 try{
  w.__bookVisualConfig={origin:'http://reader.test',token:'test',warnings:[]};w.postMessage=data=>events.push(data);w.console.error=()=>{};
  w.eval(fs.readFileSync('app/visual-runtime.js','utf8'));w.BookVisual.ready();assert.equal(events.at(-1).kind,'ready');
  w.console.error(new Error('caught render failure'));assert.match(w.BookVisual.status.errors[0],/caught render failure/);
  const rejection=new w.Event('unhandledrejection');rejection.reason=new Error('async failure');w.dispatchEvent(rejection);
  const csp=new w.Event('securitypolicyviolation');csp.effectiveDirective='script-src';csp.blockedURI='https://blocked.test';w.dispatchEvent(csp);
  const script=w.document.createElement('script');script.src='https://missing.test';w.document.body.append(script);script.dispatchEvent(new w.Event('error'));
  assert.ok(w.BookVisual.status.errors.some(x=>x.includes('async failure')));assert.ok(w.BookVisual.status.errors.some(x=>x.includes('script-src')));assert.ok(w.BookVisual.status.errors.some(x=>x.includes('missing.test')));
  assert.ok(events.every(x=>x.token==='test'));
 }finally{w.close();}
});
test('failed submission is visible and recoverable; hostile source is displayed as text',async()=>{
 const dom=new JSDOM('<main></main>',{url:'http://reader.test',runScripts:'outside-only'}),w=dom.window,asked=[];
 try{
  w.fetch=async()=>({ok:true,json:async()=>({args:{source:'<script>window.pwned=true</script>'}})});w.eval(fs.readFileSync('app/visual-delivery.js','utf8'));
  const root=w.BookVisualDelivery.attempts({visual_attempts:[{id:'a'.repeat(32),title:'失败作品',status:'failed',error:'CSP blocked'}]},'b'.repeat(32),s=>asked.push(s));w.document.querySelector('main').append(root);
  assert.equal(root.open,true);root.querySelector('button').click();assert.match(asked[0],/read_visual_attempt/);assert.match(asked[0],/retry_of/);
  const details=root.querySelector('section details');details.open=true;details.dispatchEvent(new w.Event('toggle'));await settle();assert.match(details.textContent,/window.pwned/);assert.equal(w.pwned,undefined);assert.equal(details.querySelector('script'),null);
  assert.match(w.BookVisualDelivery.label({static_preview:'passed',browser_runs:[{state:'error',detail:'bad frame'}]}),/bad frame/);
  const fallback=w.BookVisualDelivery.fallback({id:'a'.repeat(32),title:'saved'});assert.equal(fallback.querySelectorAll('a').length,2);
 }finally{w.close();}
});
