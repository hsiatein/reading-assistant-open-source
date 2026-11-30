import {createClangCore} from './clang-core.js';
let core=null,base='',chain=Promise.resolve(),activeId=null;
self.onmessage=event=>{
  const request=event.data;
  chain=chain.then(async()=>{
    if(request.init){
      base=request.base;
      importScripts(base+'shared.js');
      core=createClangCore(API,{read:async name=>{const response=await fetch(base+name,{credentials:'omit'});if(!response.ok)throw new Error('无法读取 '+name);return response.arrayBuffer();}},phase=>self.postMessage({id:activeId,phase}));
      self.postMessage({initialized:true});return;
    }
    activeId=request.id;
    try{self.postMessage({id:request.id,result:await core.execute(request)});}catch(error){self.postMessage({id:request.id,error:String(error.message||error)});}
  }).catch(error=>self.postMessage({bootError:String(error.message||error)}));
};
