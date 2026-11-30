const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),zlib=require('node:zlib');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'../app/vendor/clang/8.0.1-648c4a8');let core;
test.before(async()=>{const {createClangCore}=await import('../editor/clang-core.js');const scope=vm.createContext({WebAssembly,Uint8Array,Uint32Array,ArrayBuffer,Date,Math,console:{log(){}}});vm.runInContext(fs.readFileSync(path.join(root,'shared.js'),'utf8')+';globalThis.APIClass=API;',scope);core=createClangCore(scope.APIClass,{read:name=>{const b=zlib.gunzipSync(fs.readFileSync(path.join(root,name+'.gz')));return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);}});});
test('real C compiler handles C17, stdin, UTF-8 and math without host execution',async()=>{
  const result=await core.execute({language:'c',source:'#include <stdio.h>\n#include <math.h>\nint main(void) { int x=0; scanf("%d", &x); printf("你好 %d %.1f\\n", x+2, sqrt(9)); return 0; }',stdin:'40'});
  assert.equal(result.status,'finished');assert.match(result.outputs[0].text,/你好 42 3.0/);
});
test('real C++17 STL, templates and structured binding work and cells remain independent',async()=>{
  const source='#include <iostream>\n#include <vector>\n#include <algorithm>\n#include <numeric>\nint main(){std::vector<int> v{3,1,2}; std::sort(v.begin(),v.end()); auto [a,b]=std::pair<int,int>{40,2};std::cout << a+b << " " << std::accumulate(v.begin(),v.end(),0);}'
  const result=await core.execute({language:'cpp',source});assert.equal(result.status,'finished');assert.match(result.outputs[0].text,/42 6/);
  const next=await core.execute({language:'cpp',source:'int main(){return a;}'});assert.equal(next.status,'error');assert.match(next.outputs[0].text,/undeclared identifier 'a'/);
});
test('Clang completion and diagnostics analyze source without running it',async()=>{
  const code='struct Point { int x; int y; };\nint main(){ Point p; p. }';
  const result=await core.execute({kind:'analysis',feature:'complete',language:'cpp',source:code,line:2,column:23});assert.ok(result.items.some(i=>i.label==='x'));assert.ok(result.items.some(i=>i.label==='y'));
  const bad=await core.execute({kind:'analysis',feature:'diagnostics',language:'c',source:'int main(void){while(1){}\nthis is not C;}'});assert.ok(bad.diagnostics.some(i=>i.line===2&&i.severity==='error'));
  const fatal=await core.execute({language:'c',source:'int main(void){ syntax error; }'});assert.equal(fatal.status,'error');assert.match(fatal.detail,/编译失败/);
  const exit=await core.execute({language:'c',source:'int main(void){ return 7; }'});assert.equal(exit.status,'error');assert.match(exit.detail,/退出码 7/);
});
test('browser adapter is lazy and stopping cold startup terminates the isolated frame',async()=>{
  const dom=new JSDOM('',{url:'http://reader.test',runScripts:'outside-only'}),w=dom.window;const messages=[];
  w.MessageChannel=class {constructor(){this.port1={postMessage:x=>messages.push(x),close(){}};this.port2={};}};
  try{w.eval(fs.readFileSync(path.join(__dirname,'../app/clang-engine.js'),'utf8'));const engine=w.BookClangEngine,k=engine.create({language:'c'});
    assert.equal(w.document.querySelector('iframe'),null);assert.ok(engine.analysis('complete').items.some(i=>i.label==='printf'));
    const result=k.run('int main(void){return 0;}');const frame=w.document.querySelector('iframe');assert.equal(frame.getAttribute('sandbox'),'allow-scripts');
    k.stop();assert.equal((await result).status,'interrupted');assert.equal(w.document.querySelector('iframe'),null);assert.equal(k.state().count,0);assert.ok(messages.some(x=>x.stop));
  }finally{w.close();}
});
