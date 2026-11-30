const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'../app'),read=name=>fs.readFileSync(path.join(root,name),'utf8');
const settle=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setTimeout(r,5));};
async function fixture({source='',hold=false,onPaste}={}){
 const dom=new JSDOM('<main><div id="host"><textarea></textarea></div><div id="signature" hidden></div><small id="status"></small></main>',{url:'http://reader.test',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,workers=[],textarea=w.document.querySelector('textarea');textarea.value=source;
 w.Range.prototype.getClientRects=()=>[];w.Range.prototype.getBoundingClientRect=()=>({left:0,top:0,right:0,bottom:0,width:0,height:0});
 w.fetch=async()=>({ok:true,json:async()=>({diagnostics:[],items:[],signatures:[]})});
 w.Worker=class{
  constructor(url){assert.equal(url,'/_assist/assets/formula-ocr/converter-worker-v1.js');workers.push(this);const self={postMessage:data=>{if(!this.dead)this.onmessage?.({data});}};this.ctx=vm.createContext({self,window:self,importScripts:()=>vm.runInContext(read('vendor/formula-converter/tex2typst-0.6.2.min.js'),this.ctx)});vm.runInContext(read('formula-converter-worker.js'),this.ctx);}
  postMessage(data){this.input=data;if(!hold)setImmediate(()=>this.respond());}
  respond(){if(!this.dead)this.ctx.self.onmessage({data:this.input});}
  terminate(){this.dead=true;}
 };
 for(const file of ['vendor/python-editor.js','typst-paste.js','typst-editor.js'])w.eval(read(file));
 const editor=await w.BookTypstEditor.create({parent:w.document.getElementById('host'),textarea,signature:w.document.getElementById('signature'),intelStatus:w.document.getElementById('status'),tooltipParent:w.document.querySelector('main'),onChange:text=>textarea.value=text,onRun:()=>{},onPaste});
 editor.focus();
 const content=w.document.querySelector('.cm-content');
 function key(name,extra={}){content.dispatchEvent(new w.KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true,...extra}));}
 function paste(text,items=[]){const e=new w.Event('paste',{bubbles:true,cancelable:true});Object.defineProperty(e,'clipboardData',{value:{getData:type=>type==='text/plain'?text:'',items,files:[]}});content.dispatchEvent(e);return e;}
 return {w,editor,workers,key,paste,get text(){return textarea.value;},get status(){return w.document.getElementById('status').textContent;},close(){editor.destroy();w.close();}};
}

test('real converter pastes bare math and undo restores original LaTeX, then the replaced selection',async()=>{
 const f=await fixture({source:'待替换'});try{
  f.key('a',{ctrlKey:true});f.paste(String.raw`\frac{a+b}{2}`);await settle();
  assert.equal(f.text,'$(a + b)/2$');assert.match(f.status,/已转为 Typst/);assert.equal(f.workers[0].dead,true);
  f.key('z',{ctrlKey:true});await settle();assert.equal(f.text,String.raw`\frac{a+b}{2}`);
  f.key('z',{ctrlKey:true});await settle();assert.equal(f.text,'待替换');
 }finally{f.close();}
});

test('multiple inline and display formulas preserve surrounding Chinese text',async()=>{
 const f=await fixture();try{
  f.paste(String.raw`平均数是 $\frac{a+b}{2}$，另外\(\alpha_1\)，并且：\[\sum_{i=1}^{n}i\]`);await settle();
  assert.equal(f.text,'平均数是 $(a + b)/2$，另外$alpha_1$，并且：$ sum_(i = 1)^n i $');
 }finally{f.close();}
});

test('latex fences, matrices and double-dollar math become native Typst',async()=>{
 for(const [source,expected] of [
  ['```latex\n\\frac{1}{2}\n```','$1/2$'],
  [String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`,'$ mat(a, b; c, d) $'],
  ['$$x^2$$','$ x^2 $'],
  [String.raw`x_{i+1}^2`,'$x_(i + 1)^2$']
 ]){const f=await fixture();try{f.paste(source);await settle();assert.equal(f.text,expected);}finally{f.close();}}
});

test('pasting inside existing math avoids duplicate delimiters',async()=>{
 for(const source of [String.raw`\frac{1}{2}`,String.raw`\[\frac{1}{2}\]`,String.raw`$\frac{1}{2}$`]){
  const f=await fixture({source:'$  $'});try{
   f.key('ArrowRight');f.key('ArrowRight');f.paste(source);await settle();assert.equal(f.text,'$ 1/2 $');
  }finally{f.close();}
 }
 const f=await fixture({source:'$  $'});try{f.key('ArrowRight');f.key('ArrowRight');f.paste('$x^2$');await settle();assert.equal(f.text,'$ x^2 $');}finally{f.close();}
});

test('normal text, native Typst, raw examples, and literal contexts load no converter',async()=>{
 for(const source of ['这是一段说明。','这里用 \\alpha 表示角度。',String.raw`C:\samples\notes`,'$ sum_(i=1)^n i $','#text("\\alpha")','`\\frac{a}{b}`','```typst\n$ alpha $\n```']){
  const f=await fixture();try{f.paste(source);await settle();assert.equal(f.text,source);assert.equal(f.workers.length,0);}finally{f.close();}
 }
 for(const source of ['` literal `','#text("literal")','// comment','/* comment */']){
  const f=await fixture({source});try{
   f.key('End');f.key('ArrowLeft');if(source.startsWith('#'))f.key('ArrowLeft');
   f.paste(String.raw`\frac{1}{2}`);await settle();assert.equal(f.workers.length,0,source);
  }finally{f.close();}
 }
});

test('unsupported math keeps the complete paste, including earlier convertible formulas',async()=>{
 const f=await fixture();try{
  const source=String.raw`好公式 $\frac{1}{2}$，坏公式 $\notARealMacro{x}$`;
  f.paste(source);await settle();assert.equal(f.text,source);assert.match(f.status,/未能转换，已保留原文/);
 }finally{f.close();}
});

test('image paste has priority and never starts math conversion',async()=>{
 let uploads=0;
 const f=await fixture({onPaste:event=>{if(event.clipboardData.items.length){uploads++;event.preventDefault();return true;}return false;}});try{
  f.paste(String.raw`\alpha`,[{kind:'file',type:'image/png'}]);await settle();assert.equal(uploads,1);assert.equal(f.workers.length,0);assert.equal(f.text,'');
 }finally{f.close();}
});

test('edits elsewhere map the pending range and leave the caret and new text alone',async()=>{
 const f=await fixture({hold:true});try{
  f.paste(String.raw`\alpha`);f.key('Home');f.editor.insert('前缀 ');f.key('End');f.editor.insert(' 后缀');await settle();
  f.workers[0].respond();await settle();assert.equal(f.text,'前缀 $alpha$ 后缀');f.editor.insert('!');await settle();assert.equal(f.text,'前缀 $alpha$ 后缀!');
 }finally{f.close();}
});

test('editing or undoing the pasted range cancels conversion, including late results',async()=>{
 for(const undo of [true,false]){
  const f=await fixture({hold:true});try{
   f.paste(String.raw`\alpha`);await settle();
   if(undo)f.key('z',{ctrlKey:true});else{f.key('ArrowLeft');f.editor.insert('EDIT');}
   await settle();const edited=f.text;assert.equal(f.workers[0].dead,true);f.workers[0].respond();await settle();assert.equal(f.text,edited);
  }finally{f.close();}
 }
});

test('consecutive pastes have independent jobs and destruction cancels outstanding work',async()=>{
 const f=await fixture({hold:true});try{
  f.paste(String.raw`\alpha`);f.editor.insert(' + ');f.paste(String.raw`\beta`);await settle();
  f.workers[1].respond();f.workers[0].respond();await settle();assert.equal(f.text,'$alpha$ + $beta$');
  f.paste(String.raw`\gamma`);await settle();f.editor.destroy();assert.equal(f.workers[2].dead,true);
 }finally{f.w.close();}
});

test('read-only transition and converter loading failure preserve the original',async()=>{
 const f=await fixture({hold:true});try{
  f.paste(String.raw`\alpha`);await settle();f.editor.sync({readOnly:true,breakpoints:[],currentLine:null,breakpointsLocked:true});
  assert.equal(f.workers[0].dead,true);assert.equal(f.text,String.raw`\alpha`);
 }finally{f.close();}
 const g=await fixture({hold:true});try{
  g.paste(String.raw`\alpha`);g.workers[0].onerror();await settle();assert.equal(g.text,String.raw`\alpha`);assert.match(g.status,/已保留原文/);
 }finally{g.close();}
});

test('input limits and worker timeout keep pasted source and stop the parser',async()=>{
 const f=await fixture();try{
  const source=String.raw`\alpha `+'x'.repeat(24000);f.paste(source);await settle();assert.equal(f.text,source);assert.equal(f.workers.length,0);assert.match(f.status,/过长/);
 }finally{f.close();}
 const g=await fixture({hold:true});try{
  const old=g.w.setTimeout;let timeout;
  g.w.setTimeout=(fn,ms,...args)=>{if(ms===5000){timeout=fn;return 0;}return old(fn,ms,...args);};
  g.paste(String.raw`\alpha`);timeout();await settle();assert.equal(g.text,String.raw`\alpha`);assert.equal(g.workers[0].dead,true);assert.match(g.status,/超过 5 秒/);
 }finally{g.close();}
});
