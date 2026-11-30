const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const {JSDOM}=require('jsdom');
let core;test.before(async()=>{const {createRustCore}=await import('../editor/rust-browser-core.js');core=createRustCore(async name=>zlib.gunzipSync(fs.readFileSync(path.join(__dirname,'../app/vendor/rust/weblings-test7-d0cd7a9',name+'.gz'))));});
test('actual Rust compiler runs stdin, Unicode, collections, generics and Result',async()=>{
 const source='use std::io::{self,Read}; use std::collections::HashMap; fn twice<T:std::ops::Add<Output=T>+Copy>(x:T)->T{x+x} fn main()->Result<(),Box<dyn std::error::Error>>{let mut s=String::new();io::stdin().read_to_string(&mut s)?;let x:i32=s.trim().parse()?;let mut m=HashMap::new();m.insert("x",twice(x));let v=vec![1,2,3];println!("你好 {} {}",m["x"],v.iter().sum::<i32>());Ok(())}';
 const r=await core.execute({source,stdin:'21'});assert.equal(r.status,'finished');assert.match(r.outputs[0].text,/你好 42 6/);
});
test('borrow and type checking reject invalid code without running its infinite loop',async()=>{
 const source='fn main(){let s=String::from("x");let t=s;println!("{} {}",s,t);loop{}}';
 const r=await core.execute({kind:'analysis',source});assert.ok(r.diagnostics.some(d=>d.message.includes('E0382')));
 const bad=await core.execute({source:'fn main(){let x:i32="wrong";println!("SHOULD_NOT_RUN {}",x);}'});assert.equal(bad.status,'error');assert.match(bad.outputs[0].text,/E0308/);
});
test('panic and nonzero exit fail, no host file or socket access is supplied, cells are independent',async()=>{
 const panic=await core.execute({source:'fn main(){panic!("panic-test");}'});assert.equal(panic.status,'error');assert.match(panic.outputs[0].text,/panic-test/);
 const exit=await core.execute({source:'fn main(){std::process::exit(7);}'});assert.equal(exit.status,'error');assert.match(exit.detail,/7/);
 const isolated=await core.execute({source:'fn main(){assert!(std::fs::read_to_string("/etc/passwd").is_err());assert!(std::fs::read_to_string("/work/main.rs").is_err());println!("isolated");}'});assert.equal(isolated.status,'finished');assert.match(isolated.outputs[0].text,/isolated/);
 const later=await core.execute({source:'fn main(){println!("{}",previous_cell_value);}'});assert.equal(later.status,'error');assert.match(later.outputs[0].text,/E0425/);
});
test('Rust adapter loads lazily, keeps basic completion and cancels cold startup',async()=>{
 const dom=new JSDOM('',{url:'http://reader.test',runScripts:'outside-only'}),w=dom.window;w.MessageChannel=class{constructor(){this.port1={postMessage(){},close(){}};this.port2={};}};
 try{w.eval(fs.readFileSync(path.join(__dirname,'../app/rust-browser-engine.js'),'utf8'));const engine=w.BookRustBrowserEngine,k=engine.create();assert.equal(w.document.querySelector('iframe'),null);assert.ok(engine.analysis('complete','let my_value=1').items.some(i=>i.label==='my_value'));const p=k.run('fn main(){}');assert.equal(w.document.querySelector('iframe').getAttribute('sandbox'),'allow-scripts');k.stop();assert.equal((await p).status,'interrupted');assert.equal(w.document.querySelector('iframe'),null);}finally{w.close();}
});
