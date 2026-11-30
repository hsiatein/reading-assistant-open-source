/* WASI setup and sysroot format adapted from Weblings (MIT), pinned d0cd7a9.
 * Compiler execution stays in WASM; no reader source is evaluated as JavaScript. */
import WASI from '../app/vendor/rust/weblings-test7-d0cd7a9/wasi/wasi.js';
import {Fd} from '../app/vendor/rust/weblings-test7-d0cd7a9/wasi/fd.js';
import {File,OpenFile,Directory,PreopenDirectory} from '../app/vendor/rust/weblings-test7-d0cd7a9/wasi/fs_mem.js';
const enc=new TextEncoder();
function capture(limit=64000){let text='';const decoder=new TextDecoder();return {fd:new class extends Fd {fd_write(data){const part=decoder.decode(data,{stream:true});text+=part.slice(0,Math.max(0,limit-text.length));return {ret:0,nwritten:data.length};}}(),get:()=>text};}
function parseBundle(bytes){
  if(new TextDecoder().decode(bytes.subarray(0,6))!=='RIWB1\n')throw new Error('无效 Rust 标准库');
  const size=new DataView(bytes.buffer,bytes.byteOffset+6,4).getUint32(0,true),base=10+size;
  const index=JSON.parse(new TextDecoder().decode(bytes.subarray(10,base)));
  return index.files.filter(f=>f.p!=='manifest.json').map(f=>{
    if(!/^lib\/[a-zA-Z0-9_./-]+$/.test(f.p)||f.p.split('/').includes('..')||f.o<0||f.l<0||base+f.o+f.l>bytes.length)throw new Error('无效标准库条目');
    return [f.p,new File(bytes.subarray(base+f.o,base+f.o+f.l),{readonly:true})];
  });
}
function sysroot(files){const root=new Map();for(const [path,file] of files){const parts=path.split('/'),name=parts.pop();let at=root;for(const part of parts){if(!at.has(part))at.set(part,new Map());at=at.get(part);}at.set(name,file);}const convert=m=>[...m].map(([n,v])=>[n,v instanceof Map?new Directory(convert(v)):v]);return new PreopenDirectory('/sysroot',convert(root));}
export function diagnostics(log){return log.split('\n').flatMap(line=>{try{const d=JSON.parse(line);if(d.$message_type!=='diagnostic'||!['error','warning'].includes(d.level))return [];const span=d.spans?.find(s=>s.is_primary&&s.file_name==='/work/main.rs');return [{line:span?.line_start||1,column:Math.max(0,(span?.column_start||1)-1),end_line:span?.line_end||1,end_column:Math.max(1,(span?.column_end||2)-1),severity:d.level,message:(d.code?.code?d.code.code+': ':'')+d.message,rendered:(d.rendered||d.message).replace(/\x1b\[[0-9;]*m/g,'').replaceAll('/work/main.rs','main.rs')}];}catch{return [];}});}
export function createRustCore(read,progress=()=>{}){
  let loaded=null;
  function ready(){return loaded||=(async()=>{const [compiler,bundle]=await Promise.all([read('rustc.wasm').then(bytes=>WebAssembly.compile(bytes)),read('sysroot-wasip1.bundle').then(bytes=>parseBundle(new Uint8Array(bytes)))]);return {compiler,bundle};})();}
  async function execute({kind='run',source='',stdin=''}){
    if(source.length>200000||stdin.length>64000)throw new Error('Rust 代码或输入超出限制。');
    progress('load');const {compiler,bundle}=await ready();
    const check=kind==='analysis',log=capture(128000),work=new PreopenDirectory('/work',[['main.rs',new File(enc.encode(source))]]);
    const args=['rustc','/work/main.rs','--sysroot','/sysroot','-Zunstable-options','--target','wasm32-wasip1','--edition','2024','-O','-Cpanic=abort','--error-format=json',...(check?['--emit=metadata']:[]),'-o','/work/'+(check?'main.rmeta':'main.wasm')];
    const wasi=new WASI(args,['CLIF2WASM_OBJECT=1'],[new Fd(),log.fd,log.fd,new PreopenDirectory('/tmp',[]),sysroot(bundle),work],{debug:false});
    progress('compile');let exit=1,exception='';
    try{exit=wasi.start(await WebAssembly.instantiate(compiler,{wasi_snapshot_preview1:wasi.wasiImport}));}catch(error){exception=String(error.message||error);}
    const parsed=diagnostics(log.get());
    if(check)return parsed.length||exit===0?{diagnostics:parsed}:{unavailable:true,detail:'rustc 分析失败：'+(exception||log.get()).slice(0,2000)};
    const output=parsed.map(d=>d.rendered).join('\n').slice(0,64000),bin=work.dir.contents.get('main.wasm');
    if(exit!==0||!bin?.data.length){const firstError=parsed.find(d=>d.severity==='error');const detail='Rust 编译失败'+(firstError?'：'+firstError.message:exception?'：'+exception:'');return {status:'error',outputs:[{type:'error',text:(output||log.get()||detail).slice(0,64000)}],detail,variables:[]};}
    progress('run');const out=capture(),err=capture(),runtime=new WASI(['main.wasm'],[],[new OpenFile(new File(enc.encode(stdin),{readonly:true})),out.fd,err.fd],{debug:false});
    let code=1,trap='';
    try{const module=await WebAssembly.compile(bin.data);if(WebAssembly.Module.imports(module).some(i=>i.module!=='wasi_snapshot_preview1'))throw new Error('程序请求了未提供的接口。');code=runtime.start(await WebAssembly.instantiate(module,{wasi_snapshot_preview1:runtime.wasiImport}));}catch(error){trap=String(error.message||error);}
    const text=[output,out.get(),err.get()].filter(Boolean).join('\n').slice(0,64000),detail=trap?'Rust 运行失败：'+trap:code?'Rust 程序退出码 '+code:'';
    return {status:detail?'error':'finished',outputs:[...(text?[{type:'stream',text}]:[]),...(detail?[{type:'error',text:detail.slice(0,3000)}]:[])],detail:detail.slice(0,3000),variables:[]};
  }
  return {execute};
}
