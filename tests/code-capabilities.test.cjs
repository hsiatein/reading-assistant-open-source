const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
test('service discovery fails closed, keeps browser fallback and later recovers',async()=>{
  const dom=new JSDOM('<select><option value="python">Python</option><option value="javascript">JavaScript</option></select>',{runScripts:'outside-only'}),w=dom.window;
  let online=false,calls=0;w.Worker=function(){};w.MessageChannel=function(){};w.setInterval=()=>1;
  w.fetch=async()=>{calls++;if(!online)throw new Error('offline');return {ok:true,json:async()=>({languages:{python:{ready:true,detail:'online'}}})};};
  try{w.eval(fs.readFileSync(path.join(__dirname,'../app/code-capabilities.js'),'utf8'));const c=w.BookCodeCapabilities;
    await c.refresh();c.apply(w.document.querySelector('select'),{python:'Python',javascript:'JavaScript'});
    assert.equal(w.document.querySelector('[value="python"]').disabled,true);assert.equal(w.document.querySelector('[value="javascript"]').disabled,false);
    await c.refresh();assert.equal(calls,1,'shared refresh is cached');online=true;w.dispatchEvent(new w.Event('online'));await new Promise(r=>setImmediate(r));
    assert.equal(c.ready('python'),true);assert.equal(c.ready('julia'),false);assert.equal(c.ready('javascript'),true);assert.equal(c.ready('typescript'),true);assert.equal(w.document.querySelectorAll('script').length,0,'reading never loads a compiler');
  }finally{w.close();}
});
test('browser JavaScript analysis parses without evaluating source',()=>{
  const dom=new JSDOM('',{runScripts:'outside-only'}),w=dom.window;try{
    w.eval(fs.readFileSync(path.join(__dirname,'../app/vendor/browser-engine.js'),'utf8'));
    const engine=w.BookBrowserEngine;const broken=engine.analysis('diagnostics','const x = ;');assert.equal(broken.diagnostics.length,1);
    const hints=engine.analysis('complete','const localValue = 1;\nloc',2,3);assert.ok(hints.items.some(i=>i.label==='localValue'));
    engine.analysis('diagnostics','window.didRun = true');assert.equal(w.didRun,undefined);
  }finally{w.close();}
});
