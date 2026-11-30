const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const script=fs.readFileSync('app/reader-profile.js','utf8');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
function fixture(){
 const dom=new JSDOM('<section data-ba-reader-profile></section>',{url:'http://reader.test/',runScripts:'outside-only'}),w=dom.window,requests=[];
 let server={username:'',revision:0},reject=false,hold=null;
 w.fetch=async(url,options={})=>{
  const body=options.body?JSON.parse(options.body):null;requests.push({url,body});if(!body&&hold)await hold;
  if(body){if(reject)return{ok:false,json:async()=>({detail:'用户名已在其他页面更新，请重新读取后再保存。'})};server={username:body.username.trim(),revision:server.revision+1};}
  return{ok:true,json:async()=>({...server})};
 };
 w.eval(script);
 return{w,requests,input:()=>w.document.querySelector('input'),save:()=>w.document.querySelector('button[type=submit]').click(),reload:()=>w.document.querySelector('button[type=button]').click(),
  type(value){const n=w.document.querySelector('input');n.value=value;n.dispatchEvent(new w.Event('input'));},
  set(value){server=value;},reject(){reject=true;},hold(value){hold=value;},close:()=>w.close()};
}
test('name loads, saves, clears, and broadcasts only after successful persistence',async()=>{
 const f=fixture();try{await settle();let changes=[];f.w.document.addEventListener('book-assistant:profile-changed',e=>changes.push(e.detail));
  f.type(' 小羽 ');f.save();await settle();assert.equal(f.input().value,'小羽');assert.equal(changes[0].username,'小羽');
  assert.equal(f.requests[1].body.revision,0);assert.ok(!f.w.localStorage.getItem('book-assistant:profile-changed').includes('小羽'));
  f.type('');f.save();await settle();assert.equal(changes[1].username,'');assert.equal(f.requests[2].body.revision,1);
 }finally{f.close();}
});
test('conflict retains the unsaved name and external refresh does not overwrite an edit',async()=>{
 const f=fixture();try{await settle();f.type('正在输入');f.set({username:'另一个名字',revision:2});
  f.w.dispatchEvent(new f.w.Event('focus'));await settle();assert.equal(f.input().value,'正在输入');assert.equal(f.requests.length,1);
  f.reject();f.save();await settle();assert.match(f.w.document.querySelector('p').textContent,/其他页面/);assert.equal(f.input().value,'正在输入');
  f.reload();await settle();assert.equal(f.input().value,'另一个名字');
 }finally{f.close();}
});
test('late reads preserve new typing and displayed names cannot create HTML',async()=>{
 const f=fixture();try{await settle();let resolve;f.hold(new Promise(r=>resolve=r));f.reload();f.type('还在编辑');resolve();await settle();assert.equal(f.input().value,'还在编辑');
  f.hold(null);f.set({username:'<img src=x onerror=alert(1)>',revision:1});f.reload();await settle();
  assert.equal(f.w.document.querySelector('img'),null);assert.match(f.w.document.querySelector('p').textContent,/<img/);
 }finally{f.close();}
});
