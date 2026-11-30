const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'../hardware-runner/web');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
async function fixture(saved={}){
 const d=new JSDOM(fs.readFileSync(path.join(root,'index.html'),'utf8'),{url:'http://reader.test/_assist/hardware/lab/index.html?book=b&chapter=c',runScripts:'outside-only'}),w=d.window,calls=[];
 for(const[k,v]of Object.entries(saved))w.localStorage.setItem('reading-hardware:v1:b:c:'+k,v);
 const example=JSON.parse(fs.readFileSync(path.join(root,'examples.json'),'utf8'));
 w.fetch=async(url,opts={})=>{calls.push({url,opts});let data=url==='examples.json'?example:{ready:true,tools:{renode:'Renode'}};
  if(url==='../sessions')data={id:'a'.repeat(32),kind:'renode',state:'running',output:'',detail:'running'};
  else if(url.includes('/sessions/'))data={id:'a'.repeat(32),kind:'renode',state:'paused',line:9,locals:[{name:'x',value:'<img onerror=alert(1)>'}],registers:[{name:'pc',value:'0x80000000'}],assembly:[],output:'',detail:'paused'};
  return {ok:true,json:async()=>data};};
 w.eval(fs.readFileSync(path.join(root,'lab.js'),'utf8'));await settle();
 return {d,w,calls,$:id=>w.document.getElementById(id),choose:k=>w.document.querySelector(`[data-kind=${k}]`).click()};
}
test('empty code by default, no automatic execution, per-tool drafts persist',async()=>{
 const f=await fixture();f.choose('renode');assert.equal(f.$('code').value,'');f.$('code').value='int main() {return 2;}';f.$('code').dispatchEvent(new f.w.Event('input'));f.choose('modelica');assert.equal(f.$('code').value,'');f.choose('renode');assert.match(f.$('code').value,/return 2/);assert.ok(!f.calls.some(x=>x.opts.method==='POST'));f.d.window.close();
});
test('loading an example preserves edited source until replacement is chosen',async()=>{
 const f=await fixture();f.choose('modelica');f.$('code').value='my draft';f.$('code').dispatchEvent(new f.w.Event('input'));f.$('examples').value='0';f.$('load-example').click();assert.equal(f.$('code').value,'my draft');assert.equal(f.$('replace').hidden,false);f.$('replace-yes').click();assert.match(f.$('code').value,/model Main/);f.d.window.close();
});
test('running uses the same-origin backend marker, locks tool switching and escapes values',async()=>{
 const f=await fixture();f.choose('renode');f.$('code').value='int main() {return 0;}';f.$('debug').click();await settle();const request=f.calls.find(x=>x.url==='../sessions');assert.equal(request.opts.headers['X-Book-Assistant'],'1');assert.equal(JSON.parse(request.opts.body).mode,'debug');assert.equal(f.w.document.querySelector('[data-kind=modelica]').disabled,true);assert.equal(f.$('locals').querySelector('img'),null);assert.match(f.$('locals').textContent,/<img/);assert.equal(f.$('next').disabled,false);f.d.window.close();
});
test('invalid breakpoint text never starts a session',async()=>{
 const f=await fixture();f.choose('renode');f.$('code').value='int main(){}';f.$('breakpoints').value='1, -2';f.$('run').click();await settle();assert.ok(!f.calls.some(x=>x.opts.method==='POST'));assert.match(f.$('status').textContent,/断点/);f.d.window.close();
});

test('CircuitJS restores and saves through its supported JavaScript interface',async()=>{
 const f=await fixture({circuit:'saved circuit'}),frame=f.$('circuit');let restored;
 frame.contentWindow.CircuitJS1={importCircuit:(text,sub)=>{restored={text,sub};},exportCircuit:()=> 'edited circuit'};
 frame.onload();assert.deepEqual(restored,{text:'saved circuit',sub:false});assert.equal(f.$('save-circuit').disabled,false);
 f.$('save-circuit').click();assert.equal(f.w.localStorage.getItem('reading-hardware:v1:b:c:circuit'),'edited circuit');
 assert.match(f.$('circuit-status').textContent,/已保存/);f.d.window.close();
});
