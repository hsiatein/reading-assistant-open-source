const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const panel=fs.readFileSync('app/settings.html','utf8'),script=fs.readFileSync('app/ai-settings.js','utf8');
async function settle(){for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));}
function fixture(modelResponse,shared={}){
  const dom=new JSDOM(panel,{url:'http://reader.test/book',runScripts:'outside-only'}),w=dom.window,requests=[];
  let settings={revision:0,fallback:true,preferred:{},providers:[{id:'codex',kind:'codex',name:'Codex',enabled:true,base_url:'',model:'',companion_model:'gpt-5.6-luna',images:true,tools:true,timeout:60,has_key:false}]};
  w.TextEncoder=TextEncoder;w.confirm=()=>true;
  const features={ai:'AI 讲解',discussion:'讨论板 AI',grade:'习题批改与追问',lecture:'讲课',voice:'语音问答',companion:'祥子陪读'};
  w.fetch=async(url,options={})=>{
    const body=options.body?JSON.parse(options.body):undefined;requests.push({url,body});
    if(url.endsWith('/models'))return modelResponse ? await modelResponse(body) : {ok:true,json:async()=>({models:[{id:'model-large',name:'Large',is_default:true},{id:'model-small',name:'Small'}],detail:'已获取 2 个模型'})};
    if(url.endsWith('/test'))return {ok:true,json:async()=>({ok:true,detail:'连接正常'})};
    if(url.endsWith('/draft')){
      if(shared.fail)return{ok:false,json:async()=>({detail:'草稿已在其他页面更新'})};
      if(shared.gate)await shared.gate;
      const value=JSON.parse(JSON.stringify(body)),revision=value.draft_revision+1;delete value.draft_revision;
      for(const p of value.providers){p.has_key=!!p.api_key||!!shared.draft?.settings.providers.find(old=>old.id===p.id)?.has_key;delete p.api_key;}
      shared.draft={settings:value,draft_revision:revision};return{ok:true,json:async()=>({draft:shared.draft})};
    }
    if(body){settings=JSON.parse(JSON.stringify(body));settings.revision++;for(const p of settings.providers){p.has_key=!!p.api_key||!!shared.draft?.settings.providers.find(old=>old.id===p.id)?.has_key;delete p.api_key;delete p.clear_key;}shared.draft=null;}
    return {ok:true,json:async()=>JSON.parse(JSON.stringify({settings,features,draft:shared.draft}))};
  };
  w.eval(script);const $=id=>w.document.getElementById('ba-ai-'+id);
  const open=async()=>{$('settings').open=true;$('settings').dispatchEvent(new w.Event('toggle'));await settle();};
  return {w,$,requests,open,close:()=>w.close()};
}
function input(w,node,value){if(node.type==='checkbox')node.checked=value;else node.value=value;node.dispatchEvent(new w.Event('input',{bubbles:true}));}
function labelled(card,text){return [...card.querySelectorAll('label')].find(n=>[...n.childNodes].filter(c=>c.nodeType===3).map(c=>c.textContent).join('')===text)?.querySelector('input');}
function feature(f,id){return f.w.document.querySelector(`[data-feature="${id}"]`);}
function choose(f,id,provider){const s=feature(f,id).querySelector('[data-feature-provider]');s.value=provider;s.dispatchEvent(new f.w.Event('change'));}
test('feature settings load while supplier details are closed and companion routing lives with companion controls',async()=>{
  const f=fixture();try{
    await settle();assert.equal(f.requests.length,1);assert.equal(f.$('settings').open,false);
    assert.equal(f.$('providers').querySelectorAll('section').length,1);
    assert.equal(f.$('preferences').querySelectorAll('[data-feature-provider]').length,5);
    assert.equal(f.$('settings').querySelector('[data-feature-provider]'),null);
    assert.equal(f.$('settings').querySelector('[data-model-field]'),null);
    assert.equal(f.$('settings').querySelector('input[type=number]'),null);
    assert.doesNotMatch(f.$('settings').textContent,/陪读模型|默认模型|模型支持|上限（秒）/);
    assert.ok(f.w.document.querySelector('#ba-companion-settings [data-feature-provider="companion"]'));
    assert.equal(f.$('fields').disabled,false);
    assert.ok([...f.w.document.querySelectorAll('[data-ba-ai-routing-fields]')].every(n=>!n.disabled));
  }finally{f.close();}
});
test('feature model, timeout and capability edits remain independent and survive switching suppliers',async()=>{
  const f=fixture();try{
    await settle();f.$('add').click();const provider=f.$('providers').querySelectorAll('section')[1];
    input(f.w,labelled(provider,'Base URL（含 /v1 等路径前缀）'),'https://api.test/v1');
    const providerId=provider.querySelector('[data-models]').dataset.models;
    choose(f,'ai',providerId);choose(f,'grade',providerId);
    input(f.w,labelled(feature(f,'ai'),'模型'),'explain-model');
    assert.equal(labelled(feature(f,'voice'),'模型').value,'explain-model');
    input(f.w,labelled(feature(f,'ai'),'响应等待上限（秒）'),'33');
    assert.equal(labelled(feature(f,'voice'),'响应等待上限（秒）').value,'33');
    input(f.w,labelled(feature(f,'grade'),'模型'),'grade-model');
    input(f.w,labelled(feature(f,'grade'),'响应等待上限（秒）'),'100');
    input(f.w,labelled(feature(f,'grade'),'模型支持图片输入'),false);
    choose(f,'grade','codex');assert.equal(labelled(feature(f,'grade'),'模型').value,'');
    input(f.w,labelled(feature(f,'grade'),'模型'),'codex-grader');
    choose(f,'grade',providerId);assert.equal(labelled(feature(f,'grade'),'模型').value,'grade-model');
    assert.equal(labelled(feature(f,'grade'),'响应等待上限（秒）').value,'100');
    assert.equal(labelled(feature(f,'grade'),'模型支持图片输入').checked,false);
    assert.equal(labelled(feature(f,'ai'),'模型').value,'explain-model');
    assert.equal(labelled(feature(f,'ai'),'模型支持图片输入').checked,true);
    f.$('save').click();await settle();const saved=f.requests.find(r=>r.url.endsWith('/settings')&&r.body).body;
    assert.equal(saved.feature_settings.grade.codex.model,'codex-grader');
    assert.equal(saved.feature_settings.grade[providerId].model,'grade-model');
    assert.equal(saved.feature_settings.ai[providerId].timeout,33);
    assert.equal(saved.providers[1].model,'');
  }finally{f.close();}
});
test('new provider saves credentials once, clears field, and supports ordering plus per-feature priority',async()=>{
  const f=fixture();try{
    await f.open();f.$('add').click();let cards=f.$('providers').querySelectorAll('section'),card=cards[1];
    input(f.w,labelled(card,'服务名称'),'My API');input(f.w,labelled(card,'Base URL（含 /v1 等路径前缀）'),'http://localhost:1234/v1');
    input(f.w,labelled(card,'API Key'),'a-secret');
    assert.ok([...f.$('providers').querySelectorAll('[data-test]')].every(b=>b.disabled));
    [...card.querySelectorAll('button')].find(b=>b.textContent==='上移').click();
    const grade=f.$('preferences').querySelector('[data-feature-provider="grade"]');
    grade.selectedIndex=1;grade.dispatchEvent(new f.w.Event('change'));
    input(f.w,labelled(feature(f,'grade'),'模型'),'my-model');
    let notified=0;f.w.document.addEventListener('book-assistant:ai-settings-changed',()=>notified++);
    f.$('save').click();await settle();const save=f.requests.find(r=>r.url.endsWith('/settings')&&r.body?.providers);
    assert.equal(save.body.providers[0].name,'My API');assert.equal(save.body.preferred.grade,save.body.providers[0].id);
    assert.equal(f.$('providers').querySelector('input[type=password]').value,'');assert.equal(notified,1);
    assert.equal(f.w.localStorage.length,0);assert.ok(!f.$('providers').innerHTML.includes('a-secret'));
    f.$('providers').querySelector('[data-test]').click();await settle();assert.match(f.$('settings-status').textContent,/连接正常/);
  }finally{f.close();}
});
test('temporarily disabling retains a preference; deleting explicitly returns its features to defaults',async()=>{
  const f=fixture();try{
    await f.open();f.$('add').click();let card=f.$('providers').querySelectorAll('section')[1];
    const select=f.$('preferences').querySelector('select');select.selectedIndex=2;select.dispatchEvent(new f.w.Event('change'));
    const selected=select.value;
    input(f.w,labelled(card,'启用'),false);assert.equal(f.$('preferences').querySelector('select').value,selected);
    assert.match(f.$('preferences').textContent,/已停用/);
    input(f.w,labelled(card,'启用'),true);assert.equal(f.$('preferences').querySelector('select').value,selected);
    [...card.querySelectorAll('button')].find(b=>b.textContent==='删除').click();
    assert.equal(f.$('providers').querySelectorAll('section').length,1);
    assert.equal(f.$('preferences').querySelector('select').value,'');
    assert.ok(![...f.$('providers').querySelectorAll('button')].some(b=>b.textContent==='删除'));
  }finally{f.close();}
});

test('Codex discovery preserves current models and both selectors save their chosen IDs',async()=>{
  const f=fixture();try{
    await f.open();let card=f.$('providers').querySelector('section');card.querySelector('[data-models]').click();await settle();
    const main=feature(f,'ai').querySelector('[data-model-field]'),companion=feature(f,'companion').querySelector('[data-model-field]');
    assert.equal(main.hidden,false);assert.equal(main.value,'');
    assert.equal(labelled(feature(f,'companion'),'模型').value,'gpt-5.6-luna');
    assert.equal(labelled(feature(f,'companion'),'模型').hidden,false);
    assert.equal(f.requests.filter(r=>r.body?.providers).length,0);
    main.value='model-large';main.dispatchEvent(new f.w.Event('change'));
    companion.value='model-small';companion.dispatchEvent(new f.w.Event('change'));
    assert.equal(labelled(feature(f,'companion'),'模型').hidden,true);
    f.$('save').click();await settle();const saved=f.requests.find(r=>r.url.endsWith('/settings')&&r.body?.providers).body;
    assert.equal(saved.feature_settings.ai.codex.model,'model-large');assert.equal(saved.feature_settings.companion.codex.model,'model-small');
    assert.equal(saved.providers[0].model,'');
  }finally{f.close();}
});

test('unsaved API can fetch before choosing a model; changed connection invalidates choices without losing IDs',async()=>{
  const f=fixture();try{
    await f.open();f.$('add').click();const card=f.$('providers').querySelectorAll('section')[1];
    input(f.w,labelled(card,'Base URL（含 /v1 等路径前缀）'),'https://api.test/v1');input(f.w,labelled(card,'API Key'),'new-secret');
    card.querySelector('[data-models]').click();await settle();
    const request=f.requests.find(r=>r.url.endsWith('/models'));
    assert.equal(request.body.model,'');assert.equal(request.body.api_key,'new-secret');assert.equal('has_key' in request.body,false);
    choose(f,'ai',request.body.id);
    const select=feature(f,'ai').querySelector('[data-model-field]');select.value='model-large';select.dispatchEvent(new f.w.Event('change'));
    input(f.w,labelled(card,'Base URL（含 /v1 等路径前缀）'),'https://changed.test/v1');
    assert.equal(select.hidden,true);assert.equal(labelled(feature(f,'ai'),'模型').value,'model-large');assert.equal(labelled(feature(f,'ai'),'模型').hidden,false);
    assert.equal(f.requests.filter(r=>r.body?.providers).length,0);assert.equal(f.w.localStorage.length,0);
  }finally{f.close();}
});

test('manual input, empty lists and unsupported discovery remain usable',async()=>{
  let count=0;const f=fixture(async()=>({ok:++count!==2,json:async()=>count===1?{models:[],detail:'列表为空'}:count===2?{detail:'不支持模型列表'}:{models:[{id:'<img src=x onerror=alert(1)>',name:'<b>name</b>'}],detail:'完成'}}));
  try{
    await f.open();const card=f.$('providers').querySelector('section'),get=()=>card.querySelector('[data-models]').click();
    const value=labelled(feature(f,'ai'),'模型');input(f.w,value,'custom-model');
    get();await settle();assert.equal(value.hidden,false);assert.match(card.textContent,/列表为空/);
    get();await settle();assert.match(card.textContent,/不支持模型列表/);assert.equal(value.value,'custom-model');
    get();await settle();assert.equal(card.querySelector('img'),null);assert.equal(value.value,'custom-model');
    assert.equal(value.hidden,false);assert.equal(f.$('fields').disabled,false);
  }finally{f.close();}
});

test('model requests lock saving and reload until complete; fetching alone is not an unsaved settings change',async()=>{
  let resolve;const f=fixture(()=>new Promise(r=>{resolve=r;}));try{
    await f.open();const card=f.$('providers').querySelector('section');card.querySelector('[data-models]').click();await settle();
    assert.equal(f.$('fields').disabled,true);f.$('save').click();f.$('reload').click();
    assert.ok([...f.w.document.querySelectorAll('[data-ba-ai-routing-fields]')].every(n=>n.disabled));
    assert.equal(f.requests.length,2);
    resolve({ok:true,json:async()=>({models:[{id:'one'}],detail:'完成'})});await settle();
    assert.equal(f.$('fields').disabled,false);assert.equal(card.querySelector('[data-test]').disabled,false);
    assert.ok([...f.w.document.querySelectorAll('[data-ba-ai-routing-fields]')].every(n=>!n.disabled));
  }finally{f.close();}
});

test('voice and companion choices save from their own settings and survive server drafts',async()=>{
  const shared={},f=fixture(undefined,shared);let reopened;
  try{
    await settle();f.$('add').click();const card=f.$('providers').querySelectorAll('section')[1];
    input(f.w,labelled(card,'服务名称'),'Reader API');
    input(f.w,labelled(card,'Base URL（含 /v1 等路径前缀）'),'https://reader.test/v1');
    input(f.w,labelled(card,'API Key'),'retained-secret');
    const choose=id=>{const s=f.w.document.querySelector(`[data-feature-provider="${id}"]`);s.selectedIndex=2;s.dispatchEvent(new f.w.Event('change'));return s.value;};
    const provider=choose('voice');choose('companion');
    input(f.w,labelled(feature(f,'voice'),'模型'),'voice-model');
    input(f.w,labelled(feature(f,'companion'),'模型'),'companion-model');
    f.w.dispatchEvent(new f.w.Event('pagehide'));await settle();
    reopened=fixture(undefined,shared);await settle();
    for(const id of ['voice','companion'])assert.equal(reopened.w.document.querySelector(`[data-feature-provider="${id}"]`).value,provider);
    assert.match(reopened.w.document.querySelector('#ai-features [data-ba-ai-status]').textContent,/草稿/);
    reopened.w.document.querySelector('#ba-companion-settings [data-ba-ai-apply]').click();await settle();
    const saved=reopened.requests.find(r=>r.url.endsWith('/settings')&&r.body).body;
    assert.equal(saved.preferred.voice,provider);assert.equal(saved.preferred.companion,provider);
    assert.equal(saved.feature_settings.voice[provider].model,'voice-model');
    assert.equal(saved.feature_settings.companion[provider].model,'companion-model');
    assert.equal(shared.draft,null);
    assert.ok([...reopened.w.document.querySelectorAll('[data-ba-ai-status]')].every(n=>n.textContent.includes('保存并应用')));
    assert.ok(!reopened.w.document.body.innerHTML.includes('retained-secret'));
  }finally{reopened?.close();f.close();}
});

test('unfinished API inputs auto-save to server drafts and restore after reopening without exposing the key',async()=>{
  const shared={},f=fixture(undefined,shared);let reopened;
  try{
    await f.open();f.$('add').click();const card=f.$('providers').querySelectorAll('section')[1];
    input(f.w,labelled(card,'Base URL（含 /v1 等路径前缀）'),'https://api.test/v1');input(f.w,labelled(card,'API Key'),'draft-secret');
    await new Promise(r=>setTimeout(r,720));await settle();
    assert.equal(shared.draft.settings.providers[1].model,'');assert.equal(shared.draft.settings.providers[1].has_key,true);
    assert.ok(!JSON.stringify(shared.draft).includes('draft-secret'));assert.match(f.$('settings-status').textContent,/草稿已自动保存/);
    assert.equal(f.requests.filter(r=>r.url.endsWith('/settings')&&r.body).length,0);
    reopened=fixture(undefined,shared);await reopened.open();const restored=reopened.$('providers').querySelectorAll('section')[1];
    assert.equal(labelled(restored,'Base URL（含 /v1 等路径前缀）').value,'https://api.test/v1');
    assert.equal(labelled(restored,'API Key').value,'');assert.match(labelled(restored,'API Key').placeholder,/已保存/);
    assert.equal(reopened.w.localStorage.length,0);assert.equal(reopened.w.sessionStorage.length,0);
    assert.ok(restored.querySelector('[data-test]').disabled);
  }finally{reopened?.close();f.close();}
});

test('typing during an in-flight draft write is persisted with the next revision before apply',async()=>{
  let resolve;const shared={gate:new Promise(r=>resolve=r)},f=fixture(undefined,shared);
  try{
    await f.open();let name=labelled(f.$('providers').querySelector('section'),'服务名称');input(f.w,name,'first');
    f.w.dispatchEvent(new f.w.Event('pagehide'));await settle();input(f.w,name,'latest');
    shared.gate=null;resolve();await settle();
    const writes=f.requests.filter(r=>r.url.endsWith('/draft'));assert.equal(writes.length,2);assert.equal(writes[1].body.draft_revision,1);
    assert.equal(shared.draft.settings.providers[0].name,'latest');
    f.$('save').click();await settle();assert.equal(shared.draft,null);assert.match(f.$('settings-status').textContent,/保存并应用/);
  }finally{f.close();}
});

test('failed draft synchronization retains edits, warns before unloading and blocks applying',async()=>{
  const f=fixture(undefined,{fail:true});try{
    await f.open();input(f.w,labelled(f.$('providers').querySelector('section'),'服务名称'),'my edit');
    const event=new f.w.Event('beforeunload',{cancelable:true});f.w.dispatchEvent(event);await settle();
    assert.equal(event.defaultPrevented,true);assert.match(f.$('settings-status').textContent,/暂未同步/);
    f.$('save').click();await settle();assert.equal(f.requests.filter(r=>r.url.endsWith('/settings')&&r.body).length,0);
    assert.equal(labelled(f.$('providers').querySelector('section'),'服务名称').value,'my edit');
  }finally{f.close();}
});
