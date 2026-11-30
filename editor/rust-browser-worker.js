import {createRustCore} from './rust-browser-core.js';
let core=null,activeId=null,chain=Promise.resolve();
self.onmessage=event=>{const request=event.data;chain=chain.then(async()=>{
  if(request.init){const base=request.base;core=createRustCore(async name=>{const r=await fetch(base+name,{credentials:'omit'});if(!r.ok)throw new Error('无法读取 Rust '+name);return r.arrayBuffer();},phase=>postMessage({id:activeId,phase}));postMessage({initialized:true});return;}
  activeId=request.id;try{postMessage({id:request.id,result:await core.execute(request)});}catch(error){postMessage({id:request.id,error:String(error.message||error)});}
}).catch(error=>postMessage({bootError:String(error.message||error)}));};
