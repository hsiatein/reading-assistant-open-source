/* Durable submission diagnostics; source is displayed as text, never executed. */
(()=>{'use strict';
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const button=(label,fn)=>{const b=el('button','',label);b.type='button';b.onclick=fn;return b;};
const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
async function request(url,body){const r=await fetch(url,{method:body?'POST':'GET',credentials:'same-origin',headers:body?{'Content-Type':'application/json','X-Book-Assistant':'1'}:{},body:body?JSON.stringify(body):undefined});const data=await r.json();if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'无法保存运行记录');return data;}
const report=body=>request('/_assist/visual-runtime',body);
function label(value){
 if(!value)return '源码已保存 · 尚未验证';
 const last=value.browser_runs?.[0],warnings=value.warnings||[];
 if(last&&last.state!=='ready')return '浏览器运行异常：'+last.detail;
 const text=value.static_preview==='passed'?'静态预览已通过 · 交互未全面测试':value.static_preview==='failed'?'预览失败：'+(value.error||'请查看错误记录'):'源码已保存 · 尚未验证';
 return text+(warnings.length?' · '+warnings.join('；'):'');
}
function fallback(a){const box=el('section','ba-visual-diagnostic');box.append(el('strong','','作品组件未加载，附件仍已保存：'+a.title));for(const [suffix,text] of [['file','打开附件'],['source','下载源码']]){const link=el('a','',text);link.href='/_assist/artifacts/'+a.id+'/'+suffix;link.target='_blank';link.rel='noopener';box.append(link);}return box;}
function attempts(post,board,repair,editable=true){
 if(!post.visual_attempts?.length)return null;
 const root=el('details','ba-visual-attempts'),failed=post.visual_attempts.filter(x=>['failed','interrupted'].includes(x.status)&&!x.resolved_by);
 root.open=failed.length>0;root.append(el('summary','','作品与工具提交 · '+post.visual_attempts.length+' 次'+(failed.length?' · '+failed.length+' 次未完成':'')));
 for(const a of post.visual_attempts){
  const row=el('section','ba-visual-diagnostic');row.dataset.attemptId=a.id;
  const state=a.resolved_by?'已修复':a.status==='succeeded'?(a.validation?.static_preview==='passed'?'预览通过':'已保存'):a.status==='pending'?'提交中':'未完成';
  row.append(el('strong','',a.title+' · '+state));if(a.error)row.append(el('pre','ba-discussion-error',a.error));
  if(a.validation)row.append(el('p','',label(a.validation)));
  const url='/_assist/discussions/'+board+'/visual-attempts/'+a.id;
  const source=el('details');source.append(el('summary','','查看保留的源码与参数'));let loaded=false;
  source.addEventListener('toggle',async()=>{if(!source.open||loaded)return;loaded=true;try{const data=await request(url);source.append(el('pre','',JSON.stringify(data.args,null,2)));}catch(e){loaded=false;source.append(el('p','ba-discussion-error',e.message));}});
  const download=el('a','','下载提交记录');download.href=url+'?download=true';row.append(source,download);
  if(editable&&!a.resolved_by&&['failed','interrupted'].includes(a.status))row.append(button('请 AI 修复',()=>repair('请修复失败提交 '+a.id+'。先用 read_visual_attempt 读取错误及完整源码（有 next_offset 继续读），再修正并提交；retry_of 填 '+a.id+'。若失败时已经保存 JSXGraph 纸条，更新原纸条，不要重复新增。核对返回的作品 ID 和验证状态后再报告结果。')));
  root.append(row);
 }
 return root;
}
window.BookVisualDelivery={token,report,label,attempts,fallback};
})();
