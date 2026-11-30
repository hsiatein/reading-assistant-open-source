const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const script=fs.readFileSync(path.join(__dirname,'../app/formula-capture.js'),'utf8');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setTimeout(r,1));};
function fixture({hold=false,closed=false,clone=false,timeout=false}={}){
 const dom=new JSDOM('<main><p id="formula">x² + y² = 1</p><textarea id="editor"></textarea></main><aside id="ba-panel"><section id="ba-feature-ocr"></section></aside>',{url:'http://reader.test/b/book/',runScripts:'outside-only'}),w=dom.window,d=w.document;
 const calls=[],requests=[],messages=[],clones=[];let locked=false,release;
 const rect=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
 d.querySelector('main').getBoundingClientRect=()=>rect(0,0,1000,10000);
 d.getElementById('formula').getBoundingClientRect=()=>rect(0,20,500,180);
 if(timeout){const native=w.setTimeout.bind(w);w.setTimeout=(fn,ms,...args)=>native(fn,ms===8000?25:ms,...args);}
 d.getElementById('ba-panel').hidden=closed;
 w.html2canvas=async(node,options)=>{
  calls.push(options);
  const frame=d.createElement('iframe');frame.className='html2canvas-container';d.body.append(frame);
  if(hold)await new Promise(r=>release=r);
  if(clone){
   const doc=frame.contentDocument;
   function copy(node){if(node.nodeType===1&&options.ignoreElements(node))return null;const out=node.cloneNode(false);for(const child of node.childNodes){const c=copy(child);if(c)out.append(c);}return out;}
   const root=copy(d.documentElement);root.querySelector('iframe.html2canvas-container')?.remove();doc.replaceChild(doc.adoptNode(root),doc.documentElement);
   doc.defaultView.HTMLCanvasElement.prototype.getContext=()=>({});options.onclone(doc);clones.push(doc.cloneNode(true));
  }
  return{width:200,height:100,toDataURL:()=> 'data:image/png;base64,ZmFrZQ=='};
 };
 w.BookAssistantFormulaOCR={isBusy:()=>locked,status:t=>messages.push(t),beginCapture(){if(locked)return false;locked=true;return true;},cancelCapture(t){locked=false;messages.push(t);},async recognizeCapture(data){locked=false;requests.push(data);}};
 w.BookAssistantContextMenu={close(){}};w.eval(script);
 function event(type,x,y,options={}){const e=new w.MouseEvent(type,{bubbles:true,cancelable:true,button:2,buttons:type==='pointerup'?0:2,clientX:x,clientY:y,...options});Object.defineProperty(e,'pointerId',{value:1});(options.target||d.getElementById('formula')).dispatchEvent(e);return e;}
 return{w,d,calls,requests,messages,clones,event,release:()=>release?.(),lock:()=>locked=true,close:()=>{w.dispatchEvent(new w.Event('pagehide'));w.close();}};
}
test('right-drag crops reversed corners, handles scroll/DPR and recognizes once',async()=>{
 const f=fixture();try{
  Object.defineProperty(f.w,'scrollX',{value:13});Object.defineProperty(f.w,'scrollY',{value:500});Object.defineProperty(f.w,'devicePixelRatio',{value:2});
  f.event('pointerdown',260,190);f.event('pointermove',60,90);assert.ok(f.d.querySelector('.ba-ocr-capture-box'));
  const menu=f.event('contextmenu',60,90);assert.equal(menu.defaultPrevented,true);
  f.event('pointerup',60,90);await settle();assert.equal(f.calls.length,1);assert.equal(f.requests.length,1);
  assert.deepEqual([f.calls[0].x,f.calls[0].y,f.calls[0].width,f.calls[0].height,f.calls[0].scale],[60,90,200,100,2]);
  assert.equal(f.calls[0].scrollY,0);
  assert.equal(f.calls[0].ignoreElements(f.d.getElementById('ba-panel')),true);assert.equal(f.d.querySelector('.ba-ocr-capture-box'),null);
 }finally{f.close();}
});

test('long chapters prune offscreen blocks, keep crop coordinates and omit assistive MathML',async()=>{
 const f=fixture({clone:true});try{
  const main=f.d.querySelector('main'),formula=f.d.getElementById('formula');
  formula.innerHTML+=' <mjx-container><span>visible formula</span><mjx-assistive-mml>duplicate</mjx-assistive-mml></mjx-container>';
  const offscreen=f.d.createElement('section');offscreen.id='offscreen';offscreen.innerHTML='<span>not in crop</span>'.repeat(10000);main.append(offscreen);
  offscreen.getBoundingClientRect=()=>({left:0,top:500,right:1000,bottom:10000,width:1000,height:9500});
  f.event('pointerdown',20,30);f.event('pointermove',120,80);f.event('pointerup',120,80);await settle();
  assert.equal(f.requests.length,1);assert.equal(f.clones.length,1);const clone=f.clones[0];
  assert.equal(clone.querySelector('#offscreen'),null);assert.equal(clone.querySelector('mjx-assistive-mml'),null);
  assert.equal(clone.querySelector('#formula').style.position,'fixed');assert.equal(clone.querySelector('#formula').style.top,'20px');
  assert.equal(formula.hasAttribute('data-ba-ocr-fragment'),false);assert.equal(f.d.querySelector('iframe.html2canvas-container'),null);
 }finally{f.close();}
});

test('stalled renderer times out, removes clone and ignores late result; retry succeeds',async()=>{
 const f=fixture({hold:true,timeout:true});try{
  f.event('pointerdown',20,30);f.event('pointermove',120,80);f.event('pointerup',120,80);
  await new Promise(r=>setTimeout(r,80));
  assert.match(f.messages.at(-1),/超过 8 秒/);assert.equal(f.d.querySelector('iframe.html2canvas-container'),null);
  assert.equal(f.d.querySelector('[data-ba-ocr-fragment]'),null);f.release();await settle();assert.equal(f.requests.length,0);
  f.w.html2canvas=async()=>({width:100,height:50,toDataURL:()=> 'data:image/png;base64,ZmFrZQ=='});
  f.event('pointerdown',20,30);f.event('pointermove',120,80);f.event('pointerup',120,80);await settle();assert.equal(f.requests.length,1);
 }finally{f.close();}
});
test('ordinary right click, closed OCR, editor and Shift bypass capture',async()=>{
 const f=fixture();try{
  f.event('pointerdown',20,30);f.event('pointerup',20,30);assert.equal(f.event('contextmenu',20,30).defaultPrevented,false);
  for(const options of [{shiftKey:true},{target:f.d.getElementById('editor')}]){f.event('pointerdown',20,30,options);f.event('pointermove',120,80,options);f.event('pointerup',120,80,options);}
  f.d.getElementById('ba-panel').hidden=true;f.event('pointerdown',20,30);f.event('pointermove',120,80);f.event('pointerup',120,80);
  await settle();assert.equal(f.calls.length,0);assert.equal(f.requests.length,0);
 }finally{f.close();}
});
test('Escape, lost focus, scroll and tiny rectangles never submit',async()=>{
 for(const action of ['escape','blur','scroll','tiny']){
  const f=fixture();try{
   f.event('pointerdown',20,30);f.event('pointermove',120,action==='tiny'?32:80);
   if(action==='escape')f.w.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',cancelable:true}));
   if(action==='blur')f.w.dispatchEvent(new f.w.Event('blur'));
   if(action==='scroll'){Object.defineProperty(f.w,'scrollY',{value:10});f.d.dispatchEvent(new f.w.Event('scroll'));}
   f.event('pointerup',120,action==='tiny'?32:80);await settle();assert.equal(f.requests.length,0,action);assert.equal(f.calls.length,0,action);
  }finally{f.close();}
 }
});
test('closing OCR while rendering drops the stale crop and unlocks controls',async()=>{
 const f=fixture({hold:true});try{
  f.event('pointerdown',20,30);f.event('pointermove',120,80);f.event('pointerup',120,80);await settle();
  f.d.getElementById('ba-panel').hidden=true;await settle();f.release();await settle();assert.equal(f.requests.length,0);assert.ok(f.messages.some(t=>t.includes('取消')));
 }finally{f.close();}
});
test('busy OCR never renders; embedded documents fail visibly without recognizing blank pixels',async()=>{
 const f=fixture();try{f.lock();f.event('pointerdown',20,30);f.event('pointermove',120,80);f.event('pointerup',120,80);await settle();assert.equal(f.calls.length,0);}finally{f.close();}
 const g=fixture();try{
  const frame=g.d.createElement('iframe');g.d.querySelector('main').append(frame);frame.getBoundingClientRect=()=>({left:30,top:40,right:90,bottom:70});
  g.event('pointerdown',20,30);g.event('pointermove',120,80);g.event('pointerup',120,80);await settle();assert.equal(g.requests.length,0);assert.equal(g.calls.length,0);assert.match(g.messages.at(-1),/嵌入页面/);
 }finally{g.close();}
});
