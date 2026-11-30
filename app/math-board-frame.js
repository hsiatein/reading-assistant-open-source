/* Inside an opaque-origin frame only. Do not grant it same-origin privileges. */
(()=>{'use strict';
const cfg=window.__graphConfig,send=(kind,data)=>parent.postMessage({channel:'book-math-board',token:cfg.token,kind,...data},cfg.origin);
window.__graphError=message=>{send('error',{message:String(message).slice(0,600)});window.BookVisual?.fail(message);};
window.addEventListener('error',e=>window.__graphError(e.message||'绘图脚本错误'));
window.addEventListener('unhandledrejection',e=>window.__graphError(e.reason?.message||String(e.reason)));
if(!window.JXG){window.__graphError('JSXGraph 未能加载，请重新运行。');return;}
let board;
window.__graphReady=new Promise(resolve=>{
 const box=document.getElementById('graph');
 function init(){
  if(box.clientWidth<1||box.clientHeight<1){requestAnimationFrame(init);return;}
  board=window.__graphBoard=JXG.JSXGraph.initBoard('graph',{boundingbox:[-5,5,5,-5],axis:true,showCopyright:false,showNavigation:true,keepaspectratio:true,resize:{enabled:false},pan:{enabled:true,needShift:true},zoom:{wheel:true,needShift:true},keyboard:{enabled:true}});
  // Percentage-sized containers in opaque frames can report zero during library setup.
  board.resizeContainer(box.clientWidth,box.clientHeight,true);board.setBoundingBox([-5,5,5,-5],true);board.fullUpdate();
  new ResizeObserver(()=>{const w=box.clientWidth,h=box.clientHeight;if(w>0&&h>0&&(w!==board.canvasWidth||h!==board.canvasHeight)){const bbox=board.getBoundingBox();board.resizeContainer(w,h,true);if(bbox.every(Number.isFinite))board.setBoundingBox(bbox,true);}}).observe(box);
  resolve(board);
 }
 requestAnimationFrame(init);
});
let timer,ready=false,last='';
const finite=n=>Number.isFinite(n)&&Math.abs(n)<=1e12;
function capture(){
 const state={bbox:board.getBoundingBox(),points:{},sliders:{}};
 for(const obj of Object.values(board.objects)){
  if(!obj.id||obj.id.length>128||['__proto__','prototype','constructor'].includes(obj.id))continue;
  if(obj.elType==='slider'&&finite(obj.Value())&&Object.keys(state.sliders).length<128)state.sliders[obj.id]=obj.Value();
  else if(obj.elType==='point'&&obj.isDraggable&&!obj.visProp.fixed&&finite(obj.X())&&finite(obj.Y())&&Object.keys(state.points).length<128)state.points[obj.id]=[obj.X(),obj.Y()];
 }
 if(!state.bbox.every(finite)||state.bbox[0]>=state.bbox[2]||state.bbox[1]<=state.bbox[3])delete state.bbox;
 return state;
}
function emit(){clearTimeout(timer);if(!ready)return;const state=capture(),key=JSON.stringify(state);if(last!==key){last=key;send('state',{state});}}
window.__graphFinish=()=>{
 const state=cfg.state||{};
 for(const [id,xy] of Object.entries(state.points||{})){const o=board.objects[id];if(o?.elType==='point'&&o.isDraggable&&!o.visProp.fixed)o.moveTo(xy);}
 for(const [id,value] of Object.entries(state.sliders||{})){const o=board.objects[id];if(o?.elType==='slider')o.setValue(value);}
 if(state.bbox)board.setBoundingBox(state.bbox,true);
 board.fullUpdate();last=JSON.stringify(capture());ready=true;send('ready',{});window.BookVisual?.ready();
 board.on('update',()=>{clearTimeout(timer);timer=setTimeout(emit,150);});
 board.on('up',emit);window.addEventListener('keyup',emit);
};
window.addEventListener('message',e=>{if(e.source===parent&&e.origin===cfg.origin&&e.data?.channel==='book-math-board'&&e.data.token===cfg.token&&e.data.kind==='flush'){emit();send('flushed',{});}});
})();
