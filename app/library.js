(()=>{
'use strict';
const root=document.getElementById('library');
if(!root)return;
const config=JSON.parse(document.getElementById('library-config').textContent);
const input=document.getElementById('library-search'),summary=document.getElementById('library-summary');
const groupSelect=document.getElementById('library-group'),sortSelect=document.getElementById('library-sort');
const empty=document.getElementById('library-empty'),chapters=document.getElementById('chapter-results');
const categoryOrder=[...document.querySelectorAll('.category-filter .chip')].map(b=>b.dataset.category);
const STATUS_GROUPS=[['reading','在读'],['finished','读到末尾'],['unread','未开始']];
const collator=new Intl.Collator('zh-Hans-CN',{numeric:true});
const relative=new Intl.RelativeTimeFormat('zh-CN',{numeric:'auto'});
const books=[...root.querySelectorAll('.book')].map(node=>{
  const d=node.dataset;
  return {node,id:d.id,title:d.title,category:d.category,order:+d.order,status:d.status,percent:+d.percent,
    updated:+d.updated,chapter:d.chapter,link:node.querySelector('.book-link'),
    hay:[d.title,d.category,d.id,d.chapter].join('\n').toLocaleLowerCase()};
});
const favorites=new Set(config.favorites);
const params=new URLSearchParams(location.search);
const state={view:[...root.classList].find(c=>c.startsWith('view-')).slice(5),group:root.dataset.group,sort:root.dataset.sort,
  q:params.get('q')||'',status:params.get('status')||'all',category:params.get('category')||''};
if(!STATUS_GROUPS.some(([s])=>s===state.status)&&state.status!=='favorite')state.status='all';
if(!categoryOrder.includes(state.category))state.category='';
input.value=state.q;

const esc=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const termsOf=q=>q.toLocaleLowerCase().split(/\s+/).filter(Boolean);
function highlight(text,terms){
  if(!terms.length)return esc(text);
  const low=text.toLocaleLowerCase(),marks=new Array(text.length).fill(false);
  for(const t of terms){let i=low.indexOf(t);while(i>=0){marks.fill(true,i,i+t.length);i=low.indexOf(t,i+t.length);}}
  let out='',open=false;
  for(let i=0;i<text.length;i++){
    if(marks[i]!==open){out+=marks[i]?'<mark>':'</mark>';open=marks[i];}
    out+=esc(text[i]);
  }
  return out+(open?'</mark>':'');
}
function ago(seconds){
  const diff=seconds-Date.now()/1000,abs=Math.abs(diff);
  for(const [unit,size] of [['year',31536000],['month',2592000],['week',604800],['day',86400],['hour',3600],['minute',60]])
    if(abs>=size)return relative.format(Math.round(diff/size),unit);
  return '刚刚';
}
for(const b of books){
  b.node.querySelector('.status-label').textContent=b.status==='reading'?`在读 · ${b.percent.toFixed(0)}%`:b.status==='finished'?'读到末尾':'未开始';
  if(b.updated){const t=b.node.querySelector('time');t.dateTime=new Date(b.updated*1000).toISOString();t.textContent=ago(b.updated);t.title=new Date(b.updated*1000).toLocaleString('zh-CN');}
}

const sorters={
  default:(a,b)=>a.order-b.order,
  added:(a,b)=>b.order-a.order,
  title:(a,b)=>collator.compare(a.title,b.title),
  recent:(a,b)=>(b.updated-a.updated)||(a.order-b.order),
  progress:(a,b)=>((b.status!=='unread')-(a.status!=='unread'))||(b.percent-a.percent)||(a.order-b.order),
};
function groupsOf(list){
  if(state.group==='none')return [['',list]];
  if(state.group==='status')return STATUS_GROUPS.map(([s,label])=>[label,list.filter(b=>b.status===s)]);
  return categoryOrder.map(c=>[c,list.filter(b=>b.category===c)]);
}
function render(){
  const terms=termsOf(state.q);
  const visible=books.filter(b=>terms.every(t=>b.hay.includes(t))
    &&(state.status==='all'||(state.status==='favorite'?favorites.has(b.id):b.status===state.status))
    &&(!state.category||b.category===state.category)).sort(sorters[state.sort]);
  const shown=new Set(visible);
  const container=document.createElement('div');container.className='groups';
  for(const [label,list] of groupsOf(visible)){
    if(!list.length)continue;
    const section=document.createElement('section');section.className='group';
    if(label){
      const head=document.createElement('header');head.className='group-heading';
      head.innerHTML=`<h2>${esc(label)}</h2><span>${list.length} 本</span>`;section.append(head);
      section.setAttribute('aria-label',label);
    }
    const holder=document.createElement('div');holder.className='group-books';
    for(const b of list)holder.append(b.node);
    section.append(holder);container.append(section);
  }
  for(const b of books){
    b.node.hidden=!shown.has(b);
    b.link.innerHTML=highlight(b.title,terms);
  }
  root.className='library view-'+state.view;root.dataset.group=state.group;root.dataset.sort=state.sort;
  root.replaceChildren(container);
  // Hidden cards stay in the document so keyboard order and favourites remain stable.
  const parked=document.createElement('div');parked.hidden=true;
  for(const b of books)if(!shown.has(b))parked.append(b.node);
  root.append(parked);
  const filtered=visible.length!==books.length;
  summary.textContent=filtered?`显示 ${visible.length} / ${books.length} 本`:`${books.length} 本书 · ${categoryOrder.length} 个领域`;
  empty.hidden=visible.length>0;
  for(const b of document.querySelectorAll('.segmented button'))b.setAttribute('aria-pressed',b.dataset.view===state.view);
  for(const b of document.querySelectorAll('.status-filter .chip'))b.setAttribute('aria-pressed',b.dataset.status===state.status);
  for(const b of document.querySelectorAll('.category-filter .chip'))b.setAttribute('aria-pressed',b.dataset.category===state.category);
  document.querySelector('[data-favorite-count]').textContent=books.filter(b=>favorites.has(b.id)).length;
  groupSelect.value=state.group;sortSelect.value=state.sort;
  const next=new URLSearchParams();
  if(state.q)next.set('q',state.q);if(state.status!=='all')next.set('status',state.status);if(state.category)next.set('category',state.category);
  const query=next.toString();history.replaceState(null,'',location.pathname+(query?'?'+query:'')+location.hash);
}

let saveTimer=0,saving=Promise.resolve();
function persist(){
  clearTimeout(saveTimer);
  saveTimer=setTimeout(()=>{
    const body=JSON.stringify({view:state.view,group:state.group,sort:state.sort,favorites:[...favorites]});
    saving=saving.then(()=>fetch('/_assist/library/preferences',{method:'POST',credentials:'same-origin',keepalive:true,
      headers:{'Content-Type':'application/json','X-Book-Assistant':'1'},body})).then(r=>{if(!r.ok)throw Error(r.status);})
      .catch(()=>{summary.textContent='书库偏好暂时无法保存到 助手服务器';});
  },250);
}

let searchTimer=0,searchAbort=null,expanded=false;
function chapterSearch(){
  clearTimeout(searchTimer);if(searchAbort)searchAbort.abort();expanded=false;
  const q=state.q.trim();
  if(q.length<2){chapters.hidden=true;chapters.replaceChildren();return;}
  searchTimer=setTimeout(async()=>{
    const ctrl=searchAbort=new AbortController();
    chapters.hidden=false;chapters.innerHTML='<h2>章节目录匹配<span>正在检索各书目录…首次检索需要几秒</span></h2>';
    try{
      const r=await fetch('/_assist/library/search?q='+encodeURIComponent(q),{signal:ctrl.signal,credentials:'same-origin'});
      if(!r.ok)throw Error(r.status);
      showChapters(await r.json(),termsOf(q));
    }catch(e){if(e.name!=='AbortError')chapters.innerHTML='<h2>章节目录匹配<span>章节检索暂时不可用</span></h2>';}
  },320);
}
function showChapters(data,terms){
  if(!data.total){chapters.innerHTML=`<h2>章节目录匹配<span>没有章节标题匹配（已检索 ${data.indexed} / ${data.books} 本书的目录）</span></h2>`;return;}
  const items=expanded?data.results:data.results.slice(0,12);
  chapters.innerHTML=`<h2>章节目录匹配<span>${data.total} 处${data.total>data.results.length?`，显示前 ${data.results.length} 处`:''} · 已检索 ${data.indexed} / ${data.books} 本书</span></h2><ol>`+
    items.map(r=>`<li><a href="${esc(r.url)}"><strong>${highlight(r.title,terms)}</strong><span>${highlight(r.book_title,terms)}</span></a></li>`).join('')+'</ol>'+
    (!expanded&&data.results.length>items.length?`<p class="more"><button type="button">显示全部 ${data.results.length} 处</button></p>`:'');
  const more=chapters.querySelector('.more button');
  if(more)more.addEventListener('click',()=>{expanded=true;showChapters(data,terms);});
}

input.addEventListener('input',()=>{state.q=input.value;render();chapterSearch();});
input.addEventListener('keydown',e=>{if(e.key==='Escape'&&input.value){e.preventDefault();input.value='';state.q='';render();chapterSearch();}});
document.addEventListener('keydown',e=>{
  if(e.key!=='/'||e.ctrlKey||e.metaKey||e.altKey)return;
  const t=e.target;if(t instanceof HTMLElement&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))return;
  e.preventDefault();input.focus();input.select();
});
document.querySelector('.segmented').addEventListener('click',e=>{
  const b=e.target.closest('button[data-view]');if(!b||b.dataset.view===state.view)return;state.view=b.dataset.view;render();persist();
});
groupSelect.addEventListener('change',()=>{state.group=groupSelect.value;render();persist();});
sortSelect.addEventListener('change',()=>{state.sort=sortSelect.value;render();persist();});
document.querySelector('.status-filter').addEventListener('click',e=>{
  const b=e.target.closest('.chip');if(!b)return;state.status=b.dataset.status;render();
});
document.querySelector('.category-filter').addEventListener('click',e=>{
  const b=e.target.closest('.chip');if(!b)return;state.category=state.category===b.dataset.category?'':b.dataset.category;render();
});
document.getElementById('library-reset').addEventListener('click',()=>{
  state.q='';input.value='';state.status='all';state.category='';render();chapterSearch();input.focus();
});
document.getElementById('library-random').addEventListener('click',()=>{
  const visible=books.filter(b=>!b.node.hidden),pool=visible.filter(b=>b.status!=='finished');
  const list=pool.length?pool:visible;if(!list.length)return;
  location.href=list[Math.floor(Math.random()*list.length)].link.href;
});
root.addEventListener('click',e=>{
  const b=e.target.closest('.favorite');if(!b)return;
  e.preventDefault();e.stopPropagation();
  const id=b.closest('.book').dataset.id,on=!favorites.has(id);
  on?favorites.add(id):favorites.delete(id);
  b.setAttribute('aria-pressed',on);b.closest('.book').dataset.favorite=+on;
  if(state.status==='favorite')render();
  else document.querySelector('[data-favorite-count]').textContent=books.filter(x=>favorites.has(x.id)).length;
  persist();
});
render();
if(state.q)chapterSearch();
})();
