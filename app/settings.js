/* Reading preferences on the settings page; book pages apply them. */
(()=>{'use strict';
const $=name=>document.getElementById('ba-'+name),root=document.getElementById('appearance');
if(!root)return;
const key='book-assistant:reading:settings:v1',pendingKey=key+':pending',legacyOrderKey='book-assistant:formula-order:v1';
const get=name=>{try{return JSON.parse(localStorage.getItem(name)||'null');}catch{return null;}};
const put=(name,value)=>{try{localStorage.setItem(name,JSON.stringify(value));}catch{}};
const status=text=>{for(const id of ['settings-status','search-status','formula-order-status'])if($(id))$(id).textContent=text;};
const value=(n,max)=>Number.isInteger(n)&&n>=12&&n<=max?n:null;
const formulaOrder=data=>{if(['typst','latex'].includes(data))return data;try{return localStorage.getItem(legacyOrderKey)==='latex'?'latex':'typst';}catch{return 'typst';}};
let prefs=get(key)||{},version=get(pendingKey)?1:0,saved=0,sending=null,timer=0;
const api=async body=>{
 const response=await fetch('/_assist/reading/settings',{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',keepalive:!!body,
  headers:body?{'Content-Type':'application/json','X-Book-Assistant':'1'}:{},body:body?JSON.stringify(body):undefined});
 if(!response.ok)throw Error('设置暂时无法同步');return response.json();
};
function render(data){
 prefs={font_size:value(data.font_size,32),assistant_font_size:value(data.assistant_font_size,28),search_engine:['google','bing','baidu','duckduckgo'].includes(data.search_engine)?data.search_engine:'google',formula_order:formulaOrder(data.formula_order)};
 $('search-engine').value=prefs.search_engine;
 $('formula-order').value=prefs.formula_order;
 for(const [id,name,defaultSize]of [['font-size','font_size',18],['reply-size','assistant_font_size',14]]){
  $(id).value=prefs[name]||defaultSize;$(id+'-value').textContent=prefs[name]?prefs[name]+' px':'原始字号';
 }
 root.style.setProperty('--preview-book-size',(prefs.font_size||18)+'px');
 root.style.setProperty('--preview-reply-size',(prefs.assistant_font_size||14)+'px');
 put(key,prefs);
}
async function save(){
 if(sending)return sending;
 sending=(async()=>{
  try{while(saved<version){const at=version;await api({...prefs});saved=at;}put(pendingKey,false);status('阅读设置已保存，所有书籍和浏览器共用。');}
  catch{status('阅读设置已暂存于此浏览器，连接恢复后自动同步。');}
 })();try{await sending;}finally{sending=null;}
}
async function load(){
 const at=version;
 try{const data=await api();if(version===at&&saved===version){render(data);status('阅读设置已读取，修改后自动保存。');}}
 catch{status('暂时无法连接，先使用此浏览器保存的阅读设置。');}
 if(saved<version)void save();
}
function change(data){version++;put(pendingKey,true);render(data);status('正在保存阅读设置…');clearTimeout(timer);timer=setTimeout(()=>void save(),350);}
for(const [id,name]of [['font-size','font_size'],['reply-size','assistant_font_size']])$(id).oninput=()=>change({...prefs,[name]:Number($(id).value)});
$('font-reset').onclick=()=>change({...prefs,font_size:null,assistant_font_size:null});
$('search-engine').onchange=()=>change({...prefs,search_engine:$('search-engine').value});
$('formula-order').onchange=()=>change({...prefs,formula_order:$('formula-order').value});
addEventListener('pagehide',()=>{clearTimeout(timer);if(saved<version)void save();});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&saved<version)void save();});
addEventListener('online',()=>{if(saved<version)void save();else void load();});
addEventListener('focus',()=>{if(saved===version)void load();});
addEventListener('storage',event=>{if(event.key===key&&saved===version)render(get(key)||{});});
setInterval(()=>{if(saved<version)void save();},15000);
render(prefs);void load();
})();
