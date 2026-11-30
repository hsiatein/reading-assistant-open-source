const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const bundle=fs.readFileSync(path.join(__dirname,'../app/vendor/typescript/6.0.3/typescript-worker.js'),'utf8');
function compiler(){let message;const self={postMessage:r=>message=r};const scope=vm.createContext({self,setTimeout,clearTimeout});vm.runInContext(bundle,scope);return {scope,request:data=>{self.onmessage({data:{id:1,...data}});if(message.error)throw new Error(message.error);return message.result;}};}
test('real compiler checks strict types, preserves interfaces across cells and emits only current source',()=>{
  const c=compiler();const context=['interface Point { x: number }; const p: Point = {x: 40}; console.log("previous");'];
  const result=c.request({kind:'compile',code:'const answer: number = p.x + 2; answer',context});
  assert.equal(result.diagnostics.length,0);assert.match(result.source,/p.x \+ 2/);assert.doesNotMatch(result.source,/previous|interface|: number/);
  const bad=c.request({kind:'compile',code:'const answer: number = "wrong";'});assert.match(bad.diagnostics[0].message,/TS2322/);assert.equal(bad.source,undefined);
  assert.ok(c.request({kind:'compile',code:'const answer: = ;'}).diagnostics.length);
  for(const code of ['import {a} from "x";','import("x")','export const x = 1','document.body','fetch("/secret")'])assert.ok(c.request({kind:'compile',code}).diagnostics.length,code);
  c.request({kind:'diagnostics',code:'(globalThis as any).didRun=true;'});assert.equal(c.scope.didRun,undefined);
});
test('compiler supplies member completions, signatures, hover and current-cell definitions',()=>{
  const c=compiler(),context=['interface Point { x: number; label: string }; const p: Point = {x:42,label:"ok"};'];
  assert.ok(c.request({kind:'complete',code:'p.',line:1,column:2,context}).items.some(i=>i.label==='label'));
  assert.ok(c.request({kind:'complete',code:'Math.',line:1,column:5}).items.some(i=>i.label==='sqrt'));
  assert.ok(c.request({kind:'signature',code:'Math.sqrt(',line:1,column:10}).signatures[0].label.includes('number'));
  assert.match(c.request({kind:'hover',code:'p.x',line:1,column:2,context}).info[0].label,/number/);
  assert.equal(c.request({kind:'definition',code:'const value = 42;\nvalue',line:2,column:2}).targets[0].line,1);
  assert.equal(c.request({kind:'compile',code:'// 😀\nconst 错: number = "no"'}).diagnostics[0].line,2);
});
test('TypeScript adapter does not execute invalid code, uses successful cell context, and cancels pending compilation',async()=>{
  const dom=new JSDOM('',{url:'http://reader.test',runScripts:'outside-only'}),w=dom.window;
  const requests=[],executions=[],workers=[];let cancelCompile=false;
  class Worker {constructor(){workers.push(this);}postMessage(data){requests.push(data);if(cancelCompile)return;queueMicrotask(()=>this.onmessage({data:{id:data.id,result:data.code.includes('wrong')?{diagnostics:[{line:1,column:0,message:'bad type'}]}:{diagnostics:[],source:'40 + 2'}}}));}terminate(){}}
  w.Worker=Worker;w.BookBrowserEngine={create:()=>({reset(){},run:async source=>{executions.push(source);return {status:'finished',outputs:[{type:'stream',text:'42'}]};}})};
  try{w.eval(fs.readFileSync(path.join(__dirname,'../app/typescript-engine.js'),'utf8'));const kernel=w.BookTypeScriptEngine.create();assert.equal(workers.length,0);
    const first=await kernel.run('const x: number = 40',{cellId:'a'});assert.equal(first.count,1);
    const bad=await kernel.run('wrong',{cellId:'b'});assert.equal(bad.status,'error');assert.equal(bad.count,2);assert.equal(executions.length,1);
    await kernel.analysis('diagnostics','x + 2',1,0,{cellId:'b'});assert.deepEqual([...requests.at(-1).context],['const x: number = 40']);
    await kernel.analysis('diagnostics','const x = 1',1,0,{cellId:'a'});assert.equal(requests.at(-1).context.length,0);
    cancelCompile=true;const pending=kernel.run('1',{cellId:'b'});kernel.stop();assert.equal((await pending).status,'interrupted');assert.equal(kernel.state().count,0);
    const last=requests.at(-1);workers[0].onmessage({data:{id:last.id,result:{diagnostics:[],source:'1'}}});await new Promise(r=>setImmediate(r));assert.equal(executions.length,1);
    cancelCompile=false;await kernel.analysis('diagnostics','x',1,0,{cellId:'b'});assert.equal(requests.at(-1).context.length,0);
  }finally{w.close();}
});
