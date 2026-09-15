(()=>{'use strict';
const form=document.getElementById('ba-site-search'),box=document.getElementById('ba-site-search-results');if(!form||!box)return;
const cfg=JSON.parse(document.getElementById('book-assistant-context').textContent),input=form.querySelector('input'),submit=form.querySelector('button');let serial=0;
const theme=document.getElementById('ba-site-theme'),themeKey='book-assistant:site-theme:'+cfg.book;
if(theme){let saved;try{saved=localStorage.getItem(themeKey);}catch{}let scheme=saved||(window.matchMedia?.('(prefers-color-scheme: dark)')?.matches?'slate':'default');const apply=()=>{document.body.setAttribute('data-md-color-scheme',scheme);theme.textContent=scheme==='slate'?'切换浅色':'切换深色';};apply();theme.onclick=()=>{scheme=scheme==='slate'?'default':'slate';apply();try{localStorage.setItem(themeKey,scheme);}catch{}};}
const top=document.querySelector('[data-md-component="top"]');if(top)top.onclick=()=>window.scrollTo({top:0,behavior:'smooth'});
const el=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
form.onsubmit=async e=>{e.preventDefault();const query=input.value.trim();if(!query)return;const token=++serial;submit.disabled=true;box.hidden=false;box.replaceChildren(el('p','正在搜索教程正文…'));
 try{const qs=new URLSearchParams({book:cfg.book,chapter:cfg.chapter,q:query});const r=await fetch('/_assist/book-search?'+qs);const data=await r.json();if(!r.ok)throw new Error(data.detail||'搜索失败');if(token!==serial)return;
  box.replaceChildren();const close=el('button','关闭');close.type='button';close.onclick=()=>{box.hidden=true;input.focus();};box.append(close,el('p',data.matches.length?'找到 '+data.matching_blocks+' 处匹配'+(data.truncated_matches?'，显示前 30 处，请缩小搜索范围。':''):'本次搜索未找到匹配内容。'));
  for(const match of data.matches){const a=el('a',match.title),p=el('p',match.excerpt);a.href='/b/'+cfg.book+'/'+match.chapter+(match.section&&!match.section.startsWith('block-')?'#'+encodeURIComponent(match.section):'');box.append(a,p);}
  if(!data.complete)box.append(el('p','本次搜索覆盖 '+data.scanned_chapters.length+' 个章节；更多内容可在讨论板中请 AI 继续查阅。'));
 }catch(error){box.replaceChildren(el('p',error.message));}finally{if(token===serial)submit.disabled=false;}
};
form.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Escape')box.hidden=true;});
})();
