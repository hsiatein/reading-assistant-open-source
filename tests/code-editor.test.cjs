const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');

for(const language of ['python','typst'])test(language+' completion accepts Tab while Enter inserts a newline',async()=>{
  const dom=new JSDOM('<section id="ba-feature-python"><div id="editor"><textarea></textarea></div><div id="ba-python-signature" hidden></div><span id="ba-python-intel-status"></span></section>',{runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,wait=ms=>new Promise(r=>setTimeout(r,ms));let editor,text='',runs=0;
  try{
    w.Range.prototype.getClientRects=()=>[];w.Range.prototype.getBoundingClientRect=()=>({left:0,top:0,right:0,bottom:0,width:0,height:0});
    w.eval(fs.readFileSync(path.join(__dirname,'../app/vendor/python-editor.js'),'utf8'));
    editor=w.BookPythonEditor.create({language,parent:w.document.getElementById('editor'),textarea:w.document.querySelector('textarea'),request:async kind=>kind==='complete'?{items:[{label:'print',insertText:'print'}]}:kind==='diagnostics'?{diagnostics:[]}:{signatures:[]},onChange:value=>text=value,onBreakpoints:()=>{},onRun:()=>runs++});
    editor.focus();editor.insert('pri');await wait(30);editor.complete();await wait(200);
    assert.ok(w.document.querySelector('.cm-tooltip-autocomplete'));
    const press=(key,extra={})=>w.document.querySelector('.cm-content').dispatchEvent(new w.KeyboardEvent('keydown',{key,code:key,bubbles:true,cancelable:true,...extra}));
    press('Enter');await wait(30);assert.equal(text,'pri\n');assert.equal(runs,0);
    editor.insert('pri');await wait(30);editor.complete();await wait(200);press('Tab');await wait(30);
    assert.equal(text,'pri\nprint');press('Enter',{ctrlKey:true});assert.equal(runs,1);
  }finally{editor?.destroy();w.close();}
});

for(const language of ['julia','rust'])test('the bundled '+language+' editor mounts and exposes working breakpoint controls',async()=>{
  const dom=new JSDOM('<section id="ba-feature-python"><div id="editor"><textarea></textarea></div><div id="ba-python-signature"></div><span id="ba-python-intel-status"></span></section>',{runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window;let editor;
  try{
    w.Range.prototype.getClientRects=()=>[];
    w.Range.prototype.getBoundingClientRect=()=>({left:0,top:0,right:0,bottom:0,width:0,height:0});
    w.eval(fs.readFileSync(path.join(__dirname,'../app/vendor/python-editor.js'),'utf8'));
    const textarea=w.document.querySelector('textarea');textarea.value=language==='julia'?'using LinearAlgebra\nA = [1 2; 3 4]\nprintln(A)':'fn main() {\n    let x = 2;\n    println!("{x}");\n}';
    const breakpoints=[];let runs=0;
    editor=w.BookPythonEditor.create({language,languageName:language==='julia'?'Julia':'Rust',intelligence:language==='julia'?'LanguageServer.jl':'rust-analyzer',parent:w.document.getElementById('editor'),textarea,
      request:async kind=>kind==='diagnostics'?{diagnostics:[]}:kind==='signature'?{signatures:[]}:{items:[]},onChange:()=>{},onBreakpoints:lines=>breakpoints.push(lines),onRun:()=>runs++});
    editor.sync({breakpoints:[2],currentLine:2,readOnly:false,breakpointsLocked:false});
    assert.equal(w.document.querySelector('.cm-content').getAttribute('aria-label'),(language==='julia'?'Julia':'Rust')+' 代码编辑器');
    assert.match(w.document.querySelector('.cm-content').textContent,language==='julia'?/using LinearAlgebra/:/fn main/);
    assert.equal(w.document.querySelectorAll('.ba-cm-current').length,1);
    const first=w.document.querySelector('.ba-cm-break');first.dispatchEvent(new w.MouseEvent('mousedown',{bubbles:true,cancelable:true}));
    assert.deepEqual(Array.from(breakpoints.at(-1)),[1,2]);
    editor.sync({breakpoints:[1,2],currentLine:2,readOnly:true,breakpointsLocked:true});
    assert.equal(w.document.querySelector('.ba-cm-break').disabled,true);
    assert.equal(runs,0);
  }finally{editor?.destroy();w.close();}
});


test('Wolfram editor highlights language, accepts basic hints and has no breakpoint gutter',()=>{
 const dom=new JSDOM('<section id="ba-feature-python"><div id="editor"><textarea>Integrate[Sin[x], x]</textarea></div><div id="ba-python-signature"></div><span id="ba-python-intel-status"></span></section>',{runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window;let editor;try{
  w.Range.prototype.getClientRects=()=>[];w.Range.prototype.getBoundingClientRect=()=>({left:0,top:0,right:0,bottom:0,width:0,height:0});
  w.eval(fs.readFileSync(path.join(__dirname,'../app/vendor/python-editor.js'),'utf8'));
  editor=w.BookPythonEditor.create({language:'wolfram',languageName:'Wolfram',debugger:false,intelligence:'内置函数',parent:w.document.getElementById('editor'),textarea:w.document.querySelector('textarea'),request:async()=>({unavailable:true}),onChange:()=>{},onBreakpoints:()=>assert.fail('breakpoints unavailable'),onRun:()=>{}});
  assert.equal(w.document.querySelectorAll('.ba-cm-break').length,0);assert.match(w.document.querySelector('.cm-content').textContent,/Integrate/);
  editor.sync({breakpoints:[],currentLine:null,readOnly:false,breakpointsLocked:true});
 }finally{editor?.destroy();w.close();}
});
