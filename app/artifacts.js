/* Generated code runs only after a reader action, inside an opaque-origin frame. */
(()=>{'use strict';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const button=(text,fn)=>{const n=el('button','',text);n.type='button';n.onclick=fn;return n;};
const prefix='/_assist/artifacts/';
async function api(path,body){const r=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',headers:body===undefined?{}:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw new Error(typeof data.detail==='string'?data.detail:'作品请求失败');return data;}
function render(a,p,refresh,reply){
  const card=el('section','ba-artifact');card.dataset.artifactId=a.id;const head=el('div','ba-artifact-head'),title=el('strong','',a.title),kind=el('span','',a.format==='interactive'?'交互实验':a.format==='video'?'视频':'图片');head.append(title,kind);card.append(head);
  const stage=el('div','ba-artifact-stage');stage.style.aspectRatio=(a.width||960)+' / '+(a.height||540);card.append(stage);let frame=null,code=null,info=null,busy=false;
  const status=el('p','ba-artifact-status');status.setAttribute('role','status');const actions=el('div','ba-artifact-actions');
  function showMedia(){stage.replaceChildren();frame=null;if(a.format==='video'){const video=el('video');video.src=prefix+a.id+'/file';video.controls=true;video.preload='metadata';video.playsInline=true;video.onplay=()=>document.dispatchEvent(new CustomEvent('book-assistant:speech-owner',{detail:{owner:'artifact'}}));stage.append(video);}else{const img=el('img');img.src=prefix+a.id+'/file';img.alt=a.title;img.loading='lazy';stage.append(img);}}
  function run(srcdoc){stage.replaceChildren();frame=el('iframe');frame.title=a.title;frame.setAttribute('sandbox','allow-scripts');frame.setAttribute('allow','fullscreen');frame.setAttribute('referrerpolicy','no-referrer');if(srcdoc)frame.srcdoc=srcdoc;else frame.src=prefix+a.id+'/preview';stage.append(frame);status.textContent='交互运行中 · 停止会释放页面资源';}
  showMedia();
  if(a.format==='interactive')actions.append(button('运行交互',()=>run()),button('重置',()=>run()),button('停止',()=>{showMedia();status.textContent='已停止交互';}));
  actions.append(button('全屏',async()=>{try{await stage.requestFullscreen();}catch{status.textContent='当前浏览器无法进入全屏。';}}));
  const download=el('a','',a.format==='video'?'下载 MP4':'下载 PNG');download.href=prefix+a.id+'/file';download.download='visual-'+a.id+(a.format==='video'?'.mp4':'.png');actions.append(download);
  const editor=el('details','ba-artifact-editor'),summary=el('summary','','源码与修改');editor.append(summary);let built=false;
  editor.addEventListener('toggle',async()=>{if(!editor.open||built)return;built=true;try{
    info=await api(prefix+a.id);if(!info.source){editor.append(el('p','','这是上传的媒体文件，没有可编辑的生成源码。'));if(info.origin){const link=el('a','','原始来源');link.href=info.origin;link.target='_blank';link.rel='noopener noreferrer';editor.append(link);}return;}
    const draftKey='book-assistant:artifact:source:'+a.id;code=el('textarea');code.setAttribute('aria-label','可视化 HTML 源码');code.spellcheck=false;code.rows=12;code.maxLength=60000;try{code.value=localStorage.getItem(draftKey)??info.source;}catch{code.value=info.source;}
    code.oninput=()=>{try{localStorage.setItem(draftKey,code.value);status.textContent='源码草稿保存在当前浏览器';}catch{status.textContent='草稿空间不足，请保持页面打开并保存';}};
    const controls=el('div','ba-artifact-actions'),format=el('select');format.setAttribute('aria-label','作品格式');for(const [value,label] of [['interactive','交互页面'],['image','PNG 图片'],['video','MP4 视频']])format.append(new Option(label,value));format.value=info.format;
    const makeBody=()=>({title:info.title,format:format.value,source:code.value,width:info.width||960,height:info.height||540,seconds:info.seconds||6});
    controls.append(format,button('预览草稿',async()=>{try{const result=await api('/_assist/artifact-preview',makeBody());run(result.html);status.textContent='正在预览未保存的源码';}catch(e){status.textContent=e.message;}}),button('保存新版本',async()=>{if(busy)return;busy=true;status.textContent='正在校验并渲染新版本…';try{await api(prefix+a.id+'/revise',{...makeBody(),post_revision:p.revision});localStorage.removeItem(draftKey);await refresh();}catch(e){status.textContent=e.message;}finally{busy=false;}}),button('放弃源码修改',()=>{code.value=info.source;localStorage.removeItem(draftKey);status.textContent='已恢复当前版本源码';}));
    const source=el('a','','下载 HTML 源码');source.href=prefix+a.id+'/source';controls.append(source);editor.append(code,controls,el('p','ba-artifact-hint','支持 HTML、Canvas、SVG、Three.js。视频由 renderFrame(t) 逐帧生成。保存会保留旧版本。'));
    if(info.previous){const previous=el('a','','下载上一版源码');previous.href=prefix+info.previous+'/source';editor.append(previous);}
  }catch(e){status.textContent=e.message;built=false;}});
  actions.append(button('请 AI 修改',()=>reply('请调整作品「'+a.title+'」（artifact_id: '+a.id+'）。先读取已有源码；我的修改要求是：')));
  card.append(actions,editor,status);return card;
}
window.BookAssistantArtifacts={render};
document.addEventListener('toggle',e=>{if(e.target.matches?.('.ba-discussion')&&!e.target.open){for(const frame of e.target.querySelectorAll('.ba-artifact iframe')){const note=el('p','ba-artifact-idle','交互已停止，点「运行交互」继续。');frame.replaceWith(note);}for(const video of e.target.querySelectorAll('.ba-artifact video'))video.pause();}},true);
document.addEventListener('book-assistant:speech-owner',e=>{if(e.detail?.owner!=='artifact')for(const video of document.querySelectorAll('.ba-artifact video'))video.pause();});
})();
