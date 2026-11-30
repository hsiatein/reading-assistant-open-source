const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'..');
async function settle(){for(let i=0;i<8;i++)await new Promise(r=>setTimeout(r,5));}
test('editor image import recognizes once and exports the completed LaTeX and Typst, guarding conversion in flight',async()=>{
 const f=fixture({hold:true});try{
  await f.w.BookAssistantFormulaOCR.importImage('data:image/png;base64,ZmFrZQ==');
  assert.equal(f.w.BookAssistantFormulaOCR.values().busy,true);
  f.workers[0].respond();await settle();
  const value=f.w.BookAssistantFormulaOCR.values();assert.equal(value.busy,false);assert.equal(value.latex,'x^2');assert.equal(value.typst,'$ x^2 $');
  assert.equal(f.calls.filter(r=>r.url.endsWith('/recognize')).length,1);
  await assert.rejects(()=>f.w.BookAssistantFormulaOCR.importImage('https://example.org/image.png'),/PNG/);
 }finally{f.close();}
});
function fixture({saved,prefs,hold=false}={}){
 const dom=new JSDOM(fs.readFileSync(path.join(root,'app/panel.html'),'utf8'),{url:'http://reader.test/b/book/',runScripts:'outside-only'}),w=dom.window,calls=[],events=[];
 const workers=[],clipboard=[];let ocrResponse={latex:'x^2',seconds:1.1,complete:true,cached:false},renderResponse={pages:['/_assist/notebooks/typst/'+'a'.repeat(64)+'/0.svg']},renderOK=true;
 if(saved)w.localStorage.setItem('book-assistant:formula-order:v1',saved);
 if(prefs)w.localStorage.setItem('book-assistant:reading:settings:v1',JSON.stringify(prefs));
 w.Worker=class{
  constructor(url){this.url=url;workers.push(this);const self={postMessage:data=>{if(!this.dead)this.onmessage?.({data});}};this.context=vm.createContext({self,window:self,importScripts:()=>vm.runInContext(fs.readFileSync(path.join(root,'app/vendor/formula-converter/tex2typst-0.6.2.min.js'),'utf8'),this.context)});vm.runInContext(fs.readFileSync(path.join(root,'app/formula-converter-worker.js'),'utf8'),this.context);}
  postMessage(data){this.input=data;if(!hold)setImmediate(()=>this.respond());}
  respond(){this.context.self.onmessage({data:this.input});}
  terminate(){this.dead=true;}
 };
 w.fetch=async(url,options={})=>{calls.push({url,options});return {ok:url.endsWith('/notebooks/typst')?renderOK:true,json:async()=>url.endsWith('/notebooks/typst')?renderResponse:url.endsWith('/status')?{ready:true,model:'PaddleOCR',device:'GPU'}:ocrResponse};};
 w.MathJax={typesetPromise:async()=>{},typesetClear(){}};
 w.document.execCommand=()=>{clipboard.push(w.document.activeElement.value);return true;};
 w.document.addEventListener('book-assistant:open',e=>events.push(e.detail.feature));
 w.eval(fs.readFileSync(path.join(root,'app/formula-ocr.js'),'utf8'));
 return {w,calls,events,workers,clipboard,setOCR(value){ocrResponse=value;},setRender(value,ok=true){renderResponse=value;renderOK=ok;},$:id=>w.document.getElementById('ba-ocr-'+id),close:()=>{w.dispatchEvent(new w.Event('pagehide'));w.close();}};
}
test('OCR loads lazily and recognizes only after explicit click',async()=>{
 const f=fixture();try{
  assert.equal(f.calls.length,0);
  f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:feature',{detail:{feature:'ocr',open:true}}));await settle();
  assert.equal(f.calls.length,1);
  await f.w.BookAssistantFormulaOCR.accept(new f.w.File(['fake PNG'],'formula.png',{type:'image/png'}));
  assert.equal(f.calls.length,1);assert.equal(f.$('run').disabled,false);
  f.$('run').click();await settle();assert.equal(f.calls.length,3);
  assert.equal(f.calls[1].options.headers['X-Book-Assistant'],'1');
  assert.equal(f.$('result').hidden,false);assert.equal(f.$('latex').value,'x^2');
  assert.equal(f.$('typst').value,'$ x^2 $');assert.equal(f.workers.length,1);
  assert.equal(JSON.parse(f.calls[2].options.body).compile,true);
  assert.match(f.$('typst-preview').querySelector('img').src,/\/0.svg$/);
 }finally{f.close();}
});
test('invalid uploads leave the existing result intact and never send',async()=>{
 const f=fixture();try{
  await f.w.BookAssistantFormulaOCR.accept(new f.w.File(['<svg/>'],'image.svg',{type:'image/svg+xml'}));
  assert.equal(f.calls.length,0);assert.equal(f.$('run').disabled,true);assert.match(f.$('status').textContent,/PNG/);
 }finally{f.close();}
});

test('a completed crop auto-recognizes once; cancellation restores controls and keeps the old image',async()=>{
 const f=fixture();try{
  const api=f.w.BookAssistantFormulaOCR;
  assert.equal(api.beginCapture(),true);assert.equal(api.beginCapture(),false);assert.equal(f.$('file').disabled,true);
  await api.accept(new f.w.File(['ignored'],'formula.png',{type:'image/png'}));assert.equal(f.$('image').hidden,true);
  await api.recognizeCapture('data:image/png;base64,ZmFrZQ==');await settle();
  assert.equal(f.calls.filter(x=>x.url.endsWith('/recognize')).length,1);assert.equal(f.$('latex').value,'x^2');assert.equal(f.$('file').disabled,false);
  const src=f.$('image').src;api.beginCapture();api.cancelCapture('已取消');assert.equal(f.$('image').src,src);assert.equal(f.$('run').disabled,false);
  await api.recognizeCapture('data:image/png;base64,ZmFrZQ==');assert.equal(f.calls.filter(x=>x.url.endsWith('/recognize')).length,1);
 }finally{f.close();}
});

test('successful OCR clears transient status and repeats real recognition',async()=>{
 const f=fixture();try{
  await f.w.BookAssistantFormulaOCR.accept(new f.w.File(['fake PNG'],'formula.png',{type:'image/png'}));
  f.setOCR({latex:'x^2',seconds:99,complete:true,cached:false});
  f.$('run').click();await settle();assert.equal(f.$('status').textContent,'');assert.equal(f.$('convert-status').textContent,'');assert.equal(f.$('typst-status').textContent,'');
  f.setOCR({latex:'x^3',seconds:0.5,complete:true,cached:false});
  f.$('run').click();await settle();assert.equal(f.$('status').textContent,'');assert.equal(f.$('latex').value,'x^3');
  assert.equal(f.calls.filter(x=>x.url.endsWith('/recognize')).length,2);
 }finally{f.close();}
});
test('AI handoff preserves draft and does not submit, and copying works on HTTP',async()=>{
 const f=fixture();try{
  const question=f.w.document.getElementById('ba-question');question.value='现有问题';f.$('latex').value='x^2';
  f.$('ask').click();assert.equal(f.events.at(-1),'ai');assert.match(question.value,/现有问题[\s\S]*x\^2/);assert.equal(f.calls.length,0);
  f.$('copy-block').click();await settle();assert.equal(f.$('copy-block').textContent,'已复制');assert.equal(f.$('status').textContent,'');
 }finally{f.close();}
});
test('formula text is never injected as HTML',async()=>{
 const f=fixture();try{
  f.$('latex').value='<img src=x onerror=alert(1)>';f.$('latex').dispatchEvent(new f.w.Event('input'));await new Promise(r=>setTimeout(r,400));
  assert.equal(f.$('preview').querySelector('img'),null);assert.match(f.$('preview').textContent,/<img/);
 }finally{f.close();}
});

test('Typst defaults first; settings changes preserve results and override legacy order across tabs',async()=>{
 const f=fixture();try{
  assert.equal(f.$('formats').firstElementChild.id,'ba-ocr-typst-section');assert.equal(f.workers.length,0);
  assert.equal(f.$('order'),null);assert.equal(f.w.document.querySelector('#ba-feature-ocr a[href="/settings#ocr"]'),null);
  f.$('latex').value='x^2';f.$('typst').value='$ x^2 $';
  f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:reading-settings',{detail:{formula_order:'latex'}}));
  assert.equal(f.$('formats').firstElementChild.id,'ba-ocr-latex-section');
  f.w.dispatchEvent(new f.w.StorageEvent('storage',{key:'book-assistant:formula-order:v1',newValue:'typst'}));assert.equal(f.$('formats').firstElementChild.id,'ba-ocr-latex-section');
  f.w.localStorage.setItem('book-assistant:reading:settings:v1',JSON.stringify({formula_order:'typst'}));
  f.w.dispatchEvent(new f.w.StorageEvent('storage',{key:'book-assistant:reading:settings:v1'}));assert.equal(f.$('formats').firstElementChild.id,'ba-ocr-typst-section');
  assert.equal(f.$('latex').value,'x^2');assert.equal(f.$('typst').value,'$ x^2 $');assert.equal(f.calls.length,0);
  for(const prefs of [{formula_order:null},{formula_order:'typst'}]){
   const next=fixture({saved:'latex',prefs});try{assert.equal(next.$('formats').firstElementChild.id,prefs.formula_order?'ba-ocr-typst-section':'ba-ocr-latex-section');}finally{next.close();}
  }
 }finally{f.close();}
});
test('manual LaTeX conversion accepts delimiters, handles matrices and preserves unsupported source',async()=>{
 const f=fixture();try{
  const formula=String.raw`\[A^{-1}=\frac{1}{ad-bc}\begin{pmatrix}d&-b\\-c&a\end{pmatrix}\]`;
  f.$('latex').value=formula;f.$('convert').click();await settle();
  assert.match(f.$('typst').value,/mat\(d, -b; -c, a\)/);assert.equal(f.$('latex').value,formula);
  const last=f.$('typst').value;f.$('latex').value=String.raw`\unsupportedCommand{x}`;f.$('convert').click();await settle();
  assert.equal(f.$('typst').value,last);assert.equal(f.$('latex').value,String.raw`\unsupportedCommand{x}`);assert.match(f.$('convert-status').textContent,/转换未完成/);
  assert.equal(f.calls.filter(c=>c.url.endsWith('/recognize')).length,0);
 }finally{f.close();}
});
test('editing Typst prevents automatic overwrites; explicit conversion replaces it',async()=>{
 const f=fixture();try{
  f.$('typst').value='$ x + 7 $';f.$('typst').dispatchEvent(new f.w.Event('input'));
  f.$('latex').value='y^2';f.$('latex').dispatchEvent(new f.w.Event('input'));await new Promise(r=>setTimeout(r,570));
  assert.equal(f.$('typst').value,'$ x + 7 $');assert.equal(f.workers.length,0);assert.match(f.$('convert-status').textContent,/保留/);
  f.$('convert').click();await settle();assert.equal(f.$('typst').value,'$ y^2 $');
 }finally{f.close();}
});
test('stale conversion and preview results cannot replace newer edits, and offline rendering keeps code',async()=>{
 const f=fixture({hold:true});try{
  f.$('latex').value='x^2';f.$('convert').click();const old=f.workers[0];
  f.$('typst').value='$ manual $';f.$('typst').dispatchEvent(new f.w.Event('input'));old.respond();await settle();
  assert.equal(old.dead,true);assert.equal(f.$('typst').value,'$ manual $');
  f.setRender({detail:'本机渲染服务未连接。'},false);f.$('render-typst').click();await settle();assert.match(f.$('typst-status').textContent,/源码仍可编辑/);assert.equal(f.$('typst').value,'$ manual $');
  f.setRender({pages:['https://untrusted.example/evil.svg']});f.$('render-typst').click();await settle();assert.equal(f.$('typst-preview').querySelector('img'),null);assert.match(f.$('typst-status').textContent,/地址无效/);
 }finally{f.close();}
});
test('Typst handoff retains syntax and draft without sending, copy keeps full equation',async()=>{
 const f=fixture();try{
  f.$('typst').value='$ x^2 $';f.w.document.getElementById('ba-question').value='现有草稿';f.$('ask-typst').click();
  assert.match(f.w.document.getElementById('ba-question').value,/现有草稿[\s\S]*```typst\n\$ x\^2 \$\n```/);assert.equal(f.calls.length,0);
  f.$('copy-typst').click();await settle();assert.equal(f.clipboard.at(-1),'$ x^2 $');
  f.$('latex').value='$$x^2$$';f.$('copy-block').click();await settle();assert.equal(f.clipboard.at(-1),'$$\nx^2\n$$');
 }finally{f.close();}
});

test('late Typst preview responses do not display a different formula after editing',async()=>{
 const f=fixture();try{
  let resolve;
  f.w.fetch=async()=>{await new Promise(r=>resolve=r);return{ok:true,json:async()=>({pages:['/_assist/notebooks/typst/'+'b'.repeat(64)+'/0.svg']})};};
  f.$('typst').value='$ old $';f.$('render-typst').click();
  f.$('typst').value='$ new $';f.$('typst').dispatchEvent(new f.w.Event('input'));resolve();await settle();
  assert.equal(f.$('typst-preview').querySelector('img'),null);assert.equal(f.$('typst').value,'$ new $');
 }finally{f.close();}
});
