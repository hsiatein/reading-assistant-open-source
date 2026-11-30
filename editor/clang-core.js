/* Adapter around the unmodified upstream Clang/LLD WASI build. No source eval. */
export function createClangCore(API, assets, progress=()=>{}) {
  const modules=new Map(),buffers=new Map();
  function buffer(name){if(!buffers.has(name))buffers.set(name,Promise.resolve(assets.read(name)));return buffers.get(name);}
  function module(name){if(!modules.has(name))modules.set(name,buffer(name).then(bytes=>WebAssembly.compile(bytes)));return modules.get(name);}
  async function execute({kind='run',language='cpp',source='',stdin='',feature,line=1,column=0}){
    if(!['c','cpp'].includes(language))throw new Error('不支持的 C/C++ 语言。');
    if(source.length>200000||stdin.length>64000)throw new Error('代码或输入超过长度限制。');
    let text='',phase='load';const decoder=new TextDecoder();
    const capture=raw=>{const value=decoder.decode(Uint8Array.from(raw,c=>c.charCodeAt(0)),{stream:true});if(text.length<64000)text+=value.slice(0,64000-text.length);};
    progress('load');
    const api=new API({readBuffer:buffer,compileStreaming:module,hostWrite:capture,
      clang:'clang.wasm',lld:'lld.wasm',memfs:'memfs.wasm',sysroot:'sysroot.tar'});
    api.hostLog=()=>{};api.hostLogAsync=(_message,promise)=>promise;
    try{
      await Promise.all([api.ready,module('clang.wasm'),...(kind==='run'?[module('lld.wasm')]:[])]);
      const file=language==='c'?'main.c':'main.cpp';
      api.memfs.addFile(file,new TextEncoder().encode(source));
      const flags=['-cc1','-triple','wasm32-unknown-wasi','-isysroot','/',
        ...(language==='cpp'?['-internal-isystem','/include/c++/v1']:[]),
        '-internal-isystem','/lib/clang/8.0.1/include','-internal-isystem','/include',
        '-std='+ (language==='c'?'c17':'c++17'),'-ferror-limit','20','-fmessage-length','0',
        '-Wall','-Wextra','-x',language==='c'?'c':'c++'];
      phase='compile';progress(phase);
      if(kind==='analysis'){
        if(feature==='complete'){
          const row=source.split('\n')[Math.max(0,line-1)]||'';
          const byteColumn=new TextEncoder().encode([...row].slice(0,column).join('')).length+1;
          flags.push('-code-completion-at='+file+':'+line+':'+byteColumn);
        }
        try{await api.run(await module('clang.wasm'),'clang',...flags,'-fsyntax-only',file);}catch(error){if(typeof error.code!=='number')throw error;}
        if(feature==='complete')return {items:text.split('\n').filter(s=>s.startsWith('COMPLETION: ')).slice(0,400).map(s=>{const content=s.slice(12),pos=content.indexOf(' : ');return {label:pos<0?content:content.slice(0,pos),type:'variable',detail:pos<0?'Clang':content.slice(pos+3),insertText:pos<0?content:content.slice(0,pos)};}).filter(i=>i.label!=='Pattern')};
        return {diagnostics:parseDiagnostics(text,source)};
      }
      await api.run(await module('clang.wasm'),'clang',...flags,'-O0','-emit-obj','-o','main.o',file);
      phase='link';progress(phase);
      await api.run(await module('lld.wasm'),'wasm-ld','--no-threads','-z','stack-size=1048576','--max-memory=67108864',
        '-Llib/wasm32-wasi','lib/wasm32-wasi/crt1.o','main.o',...(language==='cpp'?['-lc++','-lc++abi']:[]),'-lc','lib/clang/8.0.1/lib/wasi/libclang_rt.builtins-wasm32.a','-o','main.wasm');
      const wasm=await WebAssembly.compile(api.memfs.getFileContents('main.wasm'));
      // Only the supplied in-memory WASI environment is available to reader programs.
      if(WebAssembly.Module.imports(wasm).some(i=>i.module!=='wasi_unstable'))throw new Error('程序请求了未提供的浏览器或系统接口。');
      if(text.trim())text+='\n';else text='';
      const inputBytes=new TextEncoder().encode(stdin);api.memfs.setStdinStr(Array.from(inputBytes,b=>String.fromCharCode(b)).join(''));
      phase='run';progress(phase);
      await api.run(wasm,'main.wasm');
      text+=decoder.decode();
      return {status:'finished',outputs:text?[{type:'stream',text:text.slice(0,64000)}]:[],detail:'',variables:[]};
    }catch(error){
      text+=decoder.decode();
      if(kind==='analysis'&&phase==='compile')return {diagnostics:parseDiagnostics(text,source)};
      const detail=({load:'工具链加载失败',compile:'编译失败',link:'链接失败',run:'程序运行失败'}[phase])+': '+(typeof error.code==='number'?'退出码 '+error.code:String(error.message||error)).slice(0,3000);
      return {status:'error',outputs:[...(text?[{type:'stream',text:text.slice(0,64000)}]:[]),{type:'error',text:detail}],detail,variables:[]};
    }
  }
  return {execute};
}

export function parseDiagnostics(text,source){
  const lines=source.split('\n');return [...text.matchAll(/main\.(?:c|cpp):(\d+):(\d+): (fatal error|error|warning|note): ([^\n]*)/g)].slice(0,100).map(m=>{
    const line=Number(m[1]),row=lines[line-1]||'',byteColumn=Number(m[2])-1;let bytes=0,column=0;
    for(const ch of row){if(bytes>=byteColumn)break;bytes+=new TextEncoder().encode(ch).length;column++;}
    return {line,column,end_line:line,end_column:Math.min([...row].length,column+1),severity:m[3].includes('error')?'error':m[3]==='warning'?'warning':'info',message:m[4]};
  });
}
