(()=>{'use strict';
const frame=document.getElementById('ba-hardware-frame'),link=document.getElementById('ba-hardware-open');
if(!frame||!link)return;
const cfg=JSON.parse(document.getElementById('book-assistant-context').textContent);
const url='/_assist/hardware/lab/index.html?'+new URLSearchParams({book:cfg.book,chapter:cfg.chapter,title:cfg.bookTitle});
link.href=url;
document.addEventListener('book-assistant:feature',e=>{if(e.detail.feature==='hardware'&&e.detail.open&&!frame.hasAttribute('src'))frame.src=url;});
})();
