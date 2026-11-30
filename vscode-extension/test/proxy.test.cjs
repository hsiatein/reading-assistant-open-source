const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path');
const {startProxy,webviewHtml}=require('../src/proxy');
test('reader proxy streams assets and SSE, preserves API guard and isolates bridge commands',async()=>{
 const incoming=[];
 const server=http.createServer((req,res)=>{incoming.push({url:req.url,headers:req.headers});
  if(req.url==='/_assist/stream'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: ok\n\n');}
  else if(req.url==='/_assist/save'){res.writeHead(req.headers.origin===`http://127.0.0.1:${server.address().port}`&&req.headers['x-book-assistant']==='1'?200:403,{'Content-Type':'application/json'});res.end('{}');}
  else {res.writeHead(200,{'Content-Type':'text/html'});res.end('<html><head></head><body>book</body></html>');}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const proxy=await startProxy('http://127.0.0.1:'+server.address().port,path.join(__dirname,'..'));
 const origin='http://127.0.0.1:'+proxy.port;
 try{
  const html=await(await fetch(origin+'/b/book/')).text();assert.match(html,/data-channel=/);assert.match(html,/<body>book/);
  const asset=await(await fetch(origin+'/__ba_host/bridge.js')).text();assert.match(asset,/event.source !== parent/);
  assert.equal((await fetch(origin+'/_assist/save',{method:'POST',headers:{Origin:origin,'X-Book-Assistant':'1'}})).status,200);
  assert.equal((await fetch(origin+'/_assist/save',{method:'POST',headers:{Origin:'https://evil.example','X-Book-Assistant':'1'}})).status,403);
  assert.equal(await(await fetch(origin+'/_assist/stream')).text(),'data: ok\n\n');
  assert.match(await(await fetch(origin+'/__ba_runtime')).text(),/浏览器内核/);
  const wrapper=webviewHtml(proxy,'/b/book/');assert.match(wrapper,/e.source===frame.contentWindow&&e.origin===origin/);assert.throws(()=>webviewHtml(proxy,'//evil.example'));
 }finally{proxy.dispose();server.closeAllConnections();await new Promise(r=>server.close(r));}
});
test('standalone voice proxy keeps normal browser focus tracking and never injects the VS Code host',async()=>{
 const server=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html');res.end('<html><head></head><body>microphone</body></html>');});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const proxy=await startProxy('http://127.0.0.1:'+server.address().port,path.join(__dirname,'..'),{standalone:true});
 try{const text=await(await fetch('http://127.0.0.1:'+proxy.port+'/b/test/')).text();assert.doesNotMatch(text,/bridge.js|BookAssistantHost/);assert.match(text,/microphone/);}
 finally{proxy.dispose();server.closeAllConnections();await new Promise(r=>server.close(r));}
});
