/* Isolated HTTP backend for extension-host tests; no personal reader data. */
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const id='a'.repeat(32),cell='b'.repeat(32);
const focusRequests=[],observed=[];
const appRoot=path.resolve(__dirname,'../../app');
let row={id,book:'test-book',chapter:'chapter.html',revision:1,updated:Date.now()/1000,document:{title:'习题工作台',prompt:'测试题',collapsed:false,anchor:{version:1,block_id:'p',index:0,quote:'Test',edge:'after',dy:0,ratio:1,x:.5,fallback_y:0},cells:[{id:cell,kind:'code',language:'python',source:'print(42)',stdin:'',folded:false,preview:false}]},outputs:{},grades:[],batch:null};
const server=http.createServer(async(req,res)=>{
 const chunks=[];for await(const b of req)chunks.push(b);const body=chunks.length?JSON.parse(Buffer.concat(chunks)):null;
 const url=new URL(req.url,'http://fixture');let value={};
 if(url.pathname==='/test/observed'){if(body)observed.push(body);value=observed;}
 else if(url.pathname==='/_assist/status')value={ready:true,model:'fixture'};
 else if(url.pathname==='/_assist/reading/history')value=[{book:'test-book',book_title:'测试书籍',chapter:'chapter.html',title:'第一章',url:'/b/test-book/chapter.html',page_fraction:.5,percent:50,updated_at:Date.now()/1000}];
 else if(url.pathname==='/_assist/formula-ocr/status')value={ready:true};
 else if(url.pathname==='/_assist/formula-ocr/recognize')value={latex:'x^2',complete:true};
 else if(url.pathname==='/_assist/typst/analysis')value={items:[{label:'table',type:'function',insertText:'table',range:{from:{line:1,column:1},to:{line:1,column:4}}}],info:[{label:'Typst',doc:'table function'}],signatures:[],targets:[],diagnostics:[]};
 else if(url.pathname.startsWith('/_assist/conversations?')||url.pathname==='/_assist/conversations')value=[];
 else if(url.pathname.startsWith('/_assist/discussions'))value=[];
 else if(url.pathname==='/test/assets/panel.js'||url.pathname==='/test/assets/formula-ocr.js'||url.pathname==='/test/assets/discussions.js'){
  res.setHeader('Content-Type','text/javascript');res.end(fs.readFileSync(path.join(appRoot,path.basename(url.pathname))));return;
 }else if(url.pathname==='/_assist/assets/formula-ocr/converter-worker-v1.js'||url.pathname==='/_assist/assets/formula-ocr/tex2typst-0.6.2.min.js'){
  res.setHeader('Content-Type','text/javascript');res.end(fs.readFileSync(path.join(appRoot,url.pathname.endsWith('converter-worker-v1.js')?'formula-converter-worker.js':'vendor/formula-converter/tex2typst-0.6.2.min.js')));return;
 }else if(url.pathname==='/_assist/client/catalog')value={protocol:1,books:[{id:'test-book',title:'测试书籍',url:'/b/test-book/chapter.html'}]};
 else if(url.pathname==='/_assist/client/outline')value={chapters:[{chapter:'chapter.html',title:'第一章'}],complete:true};
 else if(url.pathname==='/_assist/achievements/progress')value={user_level:0,username:'',server_time:Date.now()/1000,series:['reading','sections','days','notes','submitted','correct'].map(id=>({id,name:id,value:0,level:0,fraction:0,step:10,next_target:10,unit:'次'}))};
 else if(url.pathname==='/_assist/achievements/vscode-focus'){focusRequests.push(body);value={added_ms:body.intervals.reduce((n,i)=>n+(i.end-i.start)*1000,0),server_time:Date.now()/1000};}
 else if(url.pathname==='/test/focus-requests')value=focusRequests;
 else if(url.pathname==='/_assist/code/capabilities')value={languages:{python:{ready:true},javascript:{ready:true},pyodide:{ready:true}}};
 else if(url.pathname==='/_assist/notebooks'&&req.method==='GET')value=[row];
 else if(url.pathname==='/_assist/notebooks/'+id&&req.method==='GET')value=row;
 else if(url.pathname==='/_assist/notebooks/'+id&&req.method==='POST'){
  if(body.revision!==row.revision){res.writeHead(409,{'Content-Type':'application/json'});res.end(JSON.stringify({detail:'版本冲突，草稿已保留'}));return;}
  if(JSON.stringify(body.document)!==JSON.stringify(row.document)){row.document=body.document;row.revision++;}value={revision:row.revision,updated:Date.now()/1000};
 }else if(url.pathname==='/test/remote-edit'){row.revision++;row.document.prompt='来自网页的新编辑';value=row;}
 else if(url.pathname.endsWith('/run')){const c=row.document.cells.find(c=>c.id===body.cell);row.batch={id:'c'.repeat(32),status:'finished'};row.outputs[c.id]={id:'d'.repeat(32),cell:c.id,source:c.source,status:'finished',result:{status:'finished',outputs:[{type:'stream',text:'42\n'}],count:1}};value={...row.batch,cells:[c.id]};}
 else if(url.pathname.endsWith('/browser-runs')){row.outputs[body.cell]={id:body.id,source:row.document.cells.find(c=>c.id===body.cell)?.source,status:body.result.status,result:body.result};value=row.outputs[body.cell];}
 else if(url.pathname.endsWith('/grade')){row.grades=[{id:'e'.repeat(32),revision:row.revision,status:'completed',created:Date.now()/1000,feedback:{summary:'正确',verdict:'correct',cells:[]}}];value=row.grades[0];}
 else if(url.pathname==='/_assist/notebooks/typst')value={pages:['/test/typst.svg']};
 else if(url.pathname==='/test/typst.svg'){res.writeHead(200,{'Content-Type':'image/svg+xml'});res.end('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="30"><text y="20">Typst</text></svg>');return;}
 else if(url.pathname==='/_assist/assets/browser-engine.js'){
  res.writeHead(200,{'Content-Type':'text/javascript'});res.end('window.BookBrowserEngine={create:()=>({run:async()=>({status:"finished",outputs:[{type:"stream",text:"browser bridge OK"}],count:1,generation:"ffffffff-ffff-ffff-ffff-ffffffffffff"}),stop(){}})}');return;
 }else if(url.pathname.startsWith('/b/')||url.pathname==='/'){
  res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><html><head><title>测试书</title></head><body><main><p id="p">Test book content</p></main>'+fs.readFileSync(path.join(appRoot,'panel.html'),'utf8')+'<script id="book-assistant-context" type="application/json">{"book":"test-book","bookTitle":"测试书籍","chapter":"chapter.html"}</script><script src="/test/assets/panel.js"></script><script src="/test/assets/formula-ocr.js"></script><script src="/test/assets/discussions.js"></script><script>window.BookAssistantAnchors={pick:()=>({version:1,block_id:"p",index:0,quote:"Test",edge:"after",dy:0,ratio:1,x:.5,fallback_y:0})};const prepare=window.BookAssistantAI.prepare;window.BookAssistantAI.prepare=data=>{const result=prepare(data);fetch("/test/observed",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({type:"prepareAI",quote:document.getElementById("ba-quote-text").textContent,question:document.getElementById("ba-question").value})});return result;};</script></body></html>');return;
 }else if(!url.pathname.endsWith('/stop')){res.writeHead(404,{'Content-Type':'application/json'});res.end(JSON.stringify({detail:'fixture route '+url.pathname}));return;}
 res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value));
});
server.listen(0,'127.0.0.1',()=>{
 const folder=process.argv[2];fs.mkdirSync(path.join(folder,'User'),{recursive:true});
 fs.writeFileSync(path.join(folder,'User','settings.json'),JSON.stringify({'bookAssistant.serverUrl':'http://127.0.0.1:'+server.address().port,'security.workspace.trust.enabled':false,'window.restoreWindows':'none','workbench.startupEditor':'none','extensions.autoUpdate':false}));
 fs.writeFileSync(path.join(folder,'fixture-ready.txt'),String(server.address().port));
});
