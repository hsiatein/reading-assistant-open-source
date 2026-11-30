const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),{createRequire}=require('node:module');
function moduleWith(name,vscode){const file=path.join(__dirname,'../src',name),module={exports:{}};vm.runInNewContext(fs.readFileSync(file,'utf8'),{require:id=>id==='vscode'?vscode:createRequire(file)(id),module,Buffer,URL,setInterval,clearInterval});return module.exports;}
test('OCR validates magic bytes and byte limit before sending image data',()=>{
 const {imageData}=moduleWith('tools.js',{});assert.match(imageData(Buffer.from([137,80,78,71,13,10,26,10]),'a.png'),/^data:image\/png;base64,/);
 assert.throws(()=>imageData(Buffer.from('<html/>'),'fake.png'),/PNG/);assert.throws(()=>imageData(Buffer.alloc(8*1024*1024+1),'big.png'),/8 MB/);
});
test('formula insertion targets the captured selection and uses one undoable edit',async()=>{
 const writes=[],doc={version:2,isClosed:false},range={start:1,end:3};
 const vscode={window:{showTextDocument:async d=>({edit:async(fn,options)=>{fn({replace:(r,t)=>writes.push({r,t,d,options})});return true;}})}};
 const {insert}=moduleWith('tools.js',vscode);assert.equal((await insert({document:doc,version:2,range},'$ x $','typst')).inserted,true);assert.equal(writes[0].r,range);assert.equal(writes[0].t,'$ x $');assert.equal(writes[0].options.undoStopBefore,true);
});
test('edits made during OCR or while revealing the editor preserve both versions',async()=>{
 for(const changeDuringReveal of [false,true]){
  let edits=0;const copies=[],doc={version:changeDuringReveal?2:3,isClosed:false};
  const vscode={window:{showTextDocument:async d=>{if(d===doc)doc.version++;return {edit:async()=>{edits++;return true;}};},showInformationMessage(){}},workspace:{openTextDocument:async v=>{copies.push(v);return v;}}};
  const {insert}=moduleWith('tools.js',vscode);assert.equal((await insert({document:doc,version:2,range:{}},'result','typst')).inserted,false);assert.equal(edits,0);assert.equal(copies[0].content,'result');
 }
});
test('Typst request positions round trip Chinese and emoji between UTF-16 and code points',()=>{
 const {column,character}=moduleWith('typst.js',{});assert.equal(column('中文😀 #tab',5),4);assert.equal(character('中文😀 #tab',4),5);
});
