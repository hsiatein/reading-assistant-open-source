const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
test('Typst completion replaces the LSP range after emoji and expands snippet fields',async()=>{
  const dom=new JSDOM('<main><div id="host"><textarea></textarea></div><div id="signature" hidden></div><small id="status"></small></main>',{url:'http://reader.test',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,calls=[];let editor,text='';
  try{
    w.Range.prototype.getClientRects=()=>[];w.Range.prototype.getBoundingClientRect=()=>({left:0,top:0,right:0,bottom:0,width:0,height:0});
    w.eval(fs.readFileSync(path.join(__dirname,'../app/vendor/python-editor.js'),'utf8'));
    w.eval(fs.readFileSync(path.join(__dirname,'../app/typst-editor.js'),'utf8'));
    w.fetch=async(url,options)=>{const body=JSON.parse(options.body);calls.push(body);return {ok:true,json:async()=>body.kind==='complete'?{items:[{label:'table',insertText:'table(${1:columns})$0',snippet:true,range:{from:{line:1,column:3},to:{line:1,column:6}}}]}:body.kind==='signature'?{signatures:[]}:{diagnostics:[]}};};
    editor=await w.BookTypstEditor.create({parent:w.document.getElementById('host'),textarea:w.document.querySelector('textarea'),signature:w.document.getElementById('signature'),intelStatus:w.document.getElementById('status'),tooltipParent:w.document.querySelector('main'),onChange:value=>{text=value;w.document.querySelector('textarea').value=value;},onRun:()=>assert.fail('completion must not run')});
    editor.focus();editor.insert('😀 #tab');await wait(20);editor.complete();await wait(180);
    assert.ok(w.document.querySelector('.cm-tooltip-autocomplete'),'completion popup');
    const complete=calls.find(c=>c.kind==='complete');assert.equal(complete.column,6);assert.equal(complete.code,'😀 #tab');
    w.document.querySelector('.cm-content').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Tab',code:'Tab',bubbles:true,cancelable:true}));await wait(30);
    assert.equal(text,'😀 #table(columns)');assert.equal(w.document.querySelectorAll('.ba-cm-break').length,0);
    editor.destroy();editor=null;assert.equal(w.document.querySelector('textarea').hidden,false);
  }finally{editor?.destroy();w.close();}
});
test('failed language service keeps an editable Typst document and reports unavailable',async()=>{
  const dom=new JSDOM('<div id="host"><textarea></textarea></div><div id="signature"></div><small id="status"></small>',{url:'http://reader.test',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window;let editor,text='';try{
    w.Range.prototype.getClientRects=()=>[];w.Range.prototype.getBoundingClientRect=()=>({left:0,top:0,right:0,bottom:0,width:0,height:0});
    w.eval(fs.readFileSync(path.join(__dirname,'../app/vendor/python-editor.js'),'utf8'));w.eval(fs.readFileSync(path.join(__dirname,'../app/typst-editor.js'),'utf8'));w.fetch=async()=>{throw Error('offline');};
    editor=await w.BookTypstEditor.create({parent:w.document.getElementById('host'),textarea:w.document.querySelector('textarea'),signature:w.document.getElementById('signature'),intelStatus:w.document.getElementById('status'),tooltipParent:w.document.body,onChange:value=>{text=value;},onRun:()=>{}});
    editor.focus();editor.insert('#tab');await wait(20);editor.complete();await wait(120);editor.insert('le');await wait(20);
    assert.equal(text,'#table');assert.match(w.document.getElementById('status').textContent,/仍可编辑/);
  }finally{editor?.destroy();w.close();}
});
