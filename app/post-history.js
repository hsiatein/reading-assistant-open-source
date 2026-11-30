/* Reader-visible history: plain-text diffs, attachment snapshots, reversible restores. */
(()=>{'use strict';
const node=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
const actor=x=>x==='assistant'?'AI':x==='user'?'我':'已有内容';
async function api(url,body){const r=await fetch(url,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw new Error(typeof data.detail==='string'?data.detail:'版本请求失败');return data;}
function render(post,board,refresh,deleted){
  const root=node('details');root.className='ba-post-history';root.append(node('summary','修改记录'+(post.version_count?' · '+post.version_count+' 个版本':'')));
  const box=node('div'),status=node('p');status.setAttribute('role','status');root.append(box,status);let loaded=false,current=null,working=false;
  root.addEventListener('toggle',async()=>{if(!root.open||loaded)return;loaded=true;try{
    const base='/_assist/discussions/'+board+'/posts/'+post.id,data=await api(base+'/versions');
    if(!data.versions.length){status.textContent='内容保存后会出现版本记录。';return;}
    const select=node('select');select.setAttribute('aria-label','选择纸条历史版本');
    const add=rows=>rows.forEach(v=>select.append(new Option('v'+v.revision+' · '+actor(v.actor)+' · '+new Date(v.created*1000).toLocaleString('zh-CN')+' · '+v.reason,v.revision)));
    add(data.versions);let before=data.next_before;
    const more=node('button','读取更早版本');more.type='button';more.hidden=!before;more.onclick=async()=>{more.disabled=true;try{const next=await api(base+'/versions?before='+before);add(next.versions);before=next.next_before;more.hidden=!before;}catch(e){status.textContent=e.message;}finally{more.disabled=false;}};
    const label=node('p'),diff=node('pre'),snapshot=node('details'),assets=node('div'),restore=node('button','恢复这个版本');restore.type='button';restore.hidden=!!deleted;
    diff.className='ba-post-diff';snapshot.append(node('summary','查看此版本全文与附件'));const text=node('pre');text.className='ba-post-snapshot';snapshot.append(text,assets);
    async function show(){restore.disabled=true;try{current=await api(base+'/versions/'+select.value);label.textContent='所选 v'+select.value+' → 当前 v'+current.current_revision+'（− 为历史内容，+ 为当前内容）';label.textContent+=' · '+(current.snapshot.kind==='jsxgraph'?'数学画板':current.snapshot.kind==='typst'?'Typst':'Markdown')+(current.format_changed?' → '+(current.current_kind==='jsxgraph'?'数学画板':current.current_kind==='typst'?'Typst':'Markdown'):'');diff.textContent=current.diff||'文字内容一致。';text.textContent=current.snapshot.text;assets.replaceChildren();for(const a of current.snapshot.assets){const link=node('a',a.title||'图片附件');link.href=a.type==='artifact'?'/_assist/artifacts/'+a.id+'/file':'/_assist/images/'+a.id;link.target='_blank';link.rel='noopener noreferrer';assets.append(link);}status.textContent=[current.format_changed?'格式不同，恢复时会一起恢复。':'',current.attachments_changed?'此版本的附件与当前版本不同，恢复时会一起恢复。':''].filter(Boolean).join(' ');restore.disabled=Number(select.value)===current.current_revision;}catch(e){current=null;status.textContent=e.message;}}
    select.onchange=show;restore.onclick=async()=>{if(!current||working)return;working=true;restore.disabled=true;status.textContent='正在恢复，当前内容也会保留为历史版本…';try{await api(base+'/restore',{revision:current.current_revision,target_revision:current.revision});await refresh();}catch(e){status.textContent=e.message;}finally{working=false;restore.disabled=false;}};
    box.append(select,more,label,diff,snapshot,restore);await show();
  }catch(e){status.textContent=e.message;loaded=false;}});
  return root;
}
window.BookAssistantPostHistory={render};
})();
