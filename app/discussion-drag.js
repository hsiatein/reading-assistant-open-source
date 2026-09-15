/* Pointer dragging changes paragraph anchors; source text never moves. */
(()=>{'use strict';
let active=null,notice=null,noticeTimer;
function announce(text){if(!notice){notice=document.createElement('div');notice.className='ba-discussion-move-status';notice.setAttribute('role','status');document.body.append(notice);}notice.textContent=text;notice.hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{notice.hidden=true;},6500);}
function install({node,handle,canMove,targets,onMove,onDragging}){
  let suppressClick=false;
  handle.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();if(suppressClick){suppressClick=false;return;}announce('按住此处拖到正文段落之间，松开保存；Esc 取消。');});
  handle.addEventListener('pointerdown',e=>{
    if(e.button!==0||active||!canMove())return;
    e.preventDefault();e.stopPropagation();
    const state={id:e.pointerId,x:e.clientX,y:e.clientY,startX:e.clientX,startY:e.clientY,dragging:false,target:null,frame:0},slots=targets();active=state;
    const line=document.createElement('div');line.className='ba-discussion-drop-line';line.hidden=true;document.body.append(line);
    try{handle.setPointerCapture(e.pointerId);}catch{}
    function choose(){
      let best=null,score=Infinity;
      for(const item of slots){
        const r=item.node.getBoundingClientRect();if(!r.height||state.x<r.left-100||state.x>r.right+100)continue;
        for(const edge of ['before','after']){const y=edge==='before'?r.top:r.bottom,d=Math.abs(state.y-y);if(d<score){score=d;best={...item,edge,y,left:r.left,width:r.width};}}
      }
      state.target=best;line.hidden=!best;
      if(best){line.style.left=best.left+'px';line.style.top=Math.max(8,Math.min(innerHeight-12,best.y))+'px';line.style.width=best.width+'px';}
    }
    function tick(){
      if(active!==state||!state.dragging)return;
      const speed=state.y<70?-Math.ceil((70-state.y)/4):state.y>innerHeight-70?Math.ceil((state.y-innerHeight+70)/4):0;
      if(speed)window.scrollBy(0,Math.max(-24,Math.min(24,speed)));
      choose();state.frame=requestAnimationFrame(tick);
    }
    function move(event){
      if(event.pointerId!==state.id)return;
      state.x=event.clientX;state.y=event.clientY;
      if(!state.dragging&&Math.hypot(state.x-state.startX,state.y-state.startY)<6)return;
      event.preventDefault();
      if(!state.dragging){state.dragging=true;onDragging(true);node.classList.add('ba-discussion-dragging');document.body.classList.add('ba-discussion-drag-active');handle.setAttribute('aria-pressed','true');announce('拖到正文段落之间，松开保存 · Esc 取消');tick();}
      choose();
    }
    function finish(cancel=false){
      if(active!==state)return;
      active=null;cancelAnimationFrame(state.frame);line.remove();node.classList.remove('ba-discussion-dragging');document.body.classList.remove('ba-discussion-drag-active');handle.removeAttribute('aria-pressed');onDragging(false);
      document.removeEventListener('pointermove',move,true);document.removeEventListener('pointerup',up,true);document.removeEventListener('pointercancel',pointerCancel,true);document.removeEventListener('keydown',key,true);window.removeEventListener('blur',abort);window.removeEventListener('pagehide',abort);
      try{handle.releasePointerCapture(state.id);}catch{}
      if(!state.dragging)return;
      suppressClick=true;setTimeout(()=>{suppressClick=false;},300);
      if(cancel||!state.target){announce(cancel?'已取消移动':'未选择正文落点，位置未改变');return;}
      const {anchor,edge}=state.target;
      Promise.resolve(onMove({...anchor,edge,ratio:edge==='before'?0:1,dy:0})).then(announce).catch(e=>announce(e.message||'位置保存失败，请重试。'));
    }
    function up(event){if(event.pointerId===state.id){state.x=event.clientX;state.y=event.clientY;if(state.dragging)choose();finish();}}
    function pointerCancel(event){if(event.pointerId===state.id)finish(true);}
    function abort(){finish(true);}
    function key(event){if(event.key==='Escape'){event.preventDefault();event.stopPropagation();finish(true);}}
    document.addEventListener('pointermove',move,{capture:true,passive:false});document.addEventListener('pointerup',up,true);document.addEventListener('pointercancel',pointerCancel,true);document.addEventListener('keydown',key,true);window.addEventListener('blur',abort);window.addEventListener('pagehide',abort);
  });
}
window.BookAssistantDiscussionDrag={install};
})();
