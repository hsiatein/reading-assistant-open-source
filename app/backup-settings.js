/* Persistent backup policy; status polling never overwrites an unsaved edit. */
(()=>{'use strict';
const $=name=>document.getElementById('ba-backup-'+name);
if(!$('form'))return;
let dirty=false,pending=false,loading=false,loaded=false,running=false,timer=0;
const size=bytes=>{let n=Number(bytes)||0,i=0;const units=['B','KiB','MiB','GiB','TiB'];while(n>=1024&&i<units.length-1){n/=1024;i++;}return (i?n.toFixed(2):String(n))+' '+units[i];};
const date=value=>value?new Date(value*1000).toLocaleString():'尚无';
function controls(){ $('fields').disabled=!loaded||pending||running||loading;$('refresh').disabled=loading||pending; }
async function api(path='',body){
 const response=await fetch('/_assist/backups'+path,{method:body!==undefined?'POST':'GET',credentials:'same-origin',cache:'no-store',
  headers:body!==undefined?{'Content-Type':'application/json','X-Book-Assistant':'1'}:{},body:body!==undefined?JSON.stringify(body):undefined});
 const data=await response.json();if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'备份请求未成功，请稍后重试。');return data;
}
function render(data){
 loaded=true;running=data.running;
 if(!dirty){$('enabled').checked=data.enabled;$('retain').value=data.retain;}
 $('count').textContent=data.count+' 份';$('bytes').textContent=size(data.total_bytes);
 $('last').textContent=date(data.latest?.created);
 $('next').textContent=!data.enabled?'已关闭自动备份':running?'当前备份完成后 24 小时内':data.next_backup<=Date.now()/1000?'即将开始':date(data.next_backup);
 $('directory').textContent=data.directory;
 $('recent').replaceChildren(...(data.recent||[]).map(row=>{const li=document.createElement('li');li.textContent=date(row.created)+' · '+size(row.bytes);li.title=row.name;return li;}));
 $('status').textContent=data.running?'正在备份并校验，完成后自动更新。':data.error||
  (dirty?'备份设置尚未保存。':data.enabled?'自动备份已开启；数量和空间仅统计这里生成的数据备份。':'自动备份已关闭，已有备份保留，可随时手动备份。');
 controls();
}
function schedule(){clearTimeout(timer);timer=setTimeout(()=>{if(document.visibilityState!=='hidden')void load();else schedule();},running?2500:30000);}
async function load(){
 if(loading||pending)return;
 loading=true;controls();try{render(await api());}catch(error){$('status').textContent=error.message||'读取备份状态失败。';}
 finally{loading=false;controls();schedule();}
}
for(const name of ['enabled','retain'])$(name).addEventListener('input',()=>{dirty=true;$('status').textContent='备份设置尚未保存。';});
$('form').addEventListener('submit',async event=>{
 event.preventDefault();if(pending||running||loading||!$('form').reportValidity())return;
 pending=true;controls();try{const data=await api('/settings',{enabled:$('enabled').checked,retain:Number($('retain').value)});dirty=false;render(data);$('status').textContent='备份设置已保存；数量限制在下一次成功备份后生效。';}
 catch(error){$('status').textContent=error.message;}finally{pending=false;controls();schedule();}
});
$('run').addEventListener('click',async()=>{
 if(pending||running||loading)return;pending=true;controls();
 try{await api('/run',{});running=true;$('status').textContent='备份已开始，可以离开此页面。';}
 catch(error){$('status').textContent=error.message;}
 finally{pending=false;controls();schedule();}
});
$('refresh').addEventListener('click',()=>void load());
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void load();});
addEventListener('pagehide',()=>clearTimeout(timer));
void load();
})();
