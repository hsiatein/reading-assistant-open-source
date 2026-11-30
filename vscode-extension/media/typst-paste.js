/* Conservative, local LaTeX math conversion. The parser loads only on a matching paste. */
(()=>{'use strict';
const latexSyntax=/\\[a-zA-Z]+|[\^_]\s*\{|\\[,;!>]/;
const escaped=(text,index)=>{let n=0;while(index>0&&text[--index]==='\\')n++;return n%2===1;};
function context(text,end){
 text=text.slice(0,end);
 let math=false,quote=false,comment=0,raw=0,line=false;
 for(let i=0;i<end;i++){
  const c=text[i],pair=text.slice(i,i+2);
  if(line){if(c==='\n')line=false;continue;}
  if(comment){if(pair==='/*'){comment++;i++;}else if(pair==='*/'){comment--;i++;}continue;}
  if(raw){if(c==='`'){const size=/^`+/.exec(text.slice(i))[0].length;if(size===raw)raw=0;i+=size-1;}continue;}
  if(quote){if(c==='"'&&!escaped(text,i))quote=false;continue;}
  if(c==='\\'){i++;continue;}
  if(pair==='//'){line=true;i++;continue;}
  if(pair==='/*'){comment++;i++;continue;}
  if(c==='`'){raw=/^`+/.exec(text.slice(i))[0].length;i+=raw-1;continue;}
  if(c==='"'){quote=true;continue;}
  if(c==='$')math=!math;
 }
 return {math,protected:!!(quote||comment||raw||line)};
}
function plan(source,insideMath){
 let text=source,forced=false;
 const fence=/^\s*```(?:latex|tex|math)\s*\n([\s\S]*?)\n```\s*$/i.exec(text);
 if(fence){text=fence[1];forced=true;}
 if(/^\s*(?:#|\/\/|\/\*|[a-z]:[\\/]|https?:\/\/)/i.test(text)||/^\s*```/.test(text))return null;
 const pieces=[];let last=0,changed=false;
 for(let i=0;i<text.length;i++){
  if(text[i]==='`'&&!escaped(text,i)){
   const ticks=/^`+/.exec(text.slice(i))[0],end=text.indexOf(ticks,i+ticks.length);
   if(end<0)return null;i=end+ticks.length-1;continue;
  }
  if(escaped(text,i))continue;
  const open=text.startsWith('$$',i)?'$$':text[i]==='$'?'$':text.startsWith('\\[',i)?'\\[':text.startsWith('\\(',i)?'\\(':null;
  if(!open)continue;
  const close=open==='\\['?'\\]':open==='\\('?'\\)':open;
  let end=text.indexOf(close,i+open.length);
  while(end>=0&&escaped(text,end))end=text.indexOf(close,end+close.length);
  if(end<0)return null;
  const body=text.slice(i+open.length,end),convert=insideMath||forced||open!=='$'||latexSyntax.test(body);
  pieces.push({text:text.slice(last,i)});
  pieces.push(convert?{latex:body,display:open==='$$'||open==='\\['}:{text:text.slice(i,end+close.length)});
  changed||=convert;last=end+close.length;i=last-1;
 }
 if(last){
  pieces.push({text:text.slice(last)});
  if(!changed)return null;
  if(insideMath&&pieces.some(p=>p.text?.trim()))return null;
  return pieces;
 }
 if(!forced&&!latexSyntax.test(text))return null;
 if(text.includes('`'))return null;
 // Bare snippets must be formulas. Prose can use explicit math delimiters.
 const withoutLabels=text.replace(/\\(?:text|textrm|textbf|textit|operatorname)\*?\{[^{}]*\}/g,'');
 if(!forced&&/[\u3400-\u9fff]/.test(withoutLabels))return null;
 return [{text:text.match(/^\s*/)[0]},{latex:text.trim(),display:/\n|\\begin\{/.test(text)},{text:text.match(/\s*$/)[0]}];
}
function convert(pieces,insideMath,signal){
 return new Promise((resolve,reject)=>{
  if(!window.Worker){reject(Error('浏览器不支持公式转换。'));return;}
  if(signal.aborted){reject(new DOMException('已取消','AbortError'));return;}
  let worker,timer,index=0,serial=0,result='';
  const finish=(error)=>{clearTimeout(timer);signal.removeEventListener('abort',abort);worker?.terminate();error?reject(error):resolve(result);};
  const abort=()=>finish(new DOMException('已取消','AbortError'));
  function next(){
   while(index<pieces.length&&pieces[index].text!==undefined)result+=pieces[index++].text;
   if(index===pieces.length){finish();return;}
   worker.postMessage({id:++serial,latex:pieces[index].latex});
  }
  try{
   worker=new Worker('/_assist/assets/formula-ocr/converter-worker-v1.js');
   signal.addEventListener('abort',abort,{once:true});
   timer=setTimeout(()=>finish(Error('转换超过 5 秒，请拆分公式。')),5000);
   worker.onerror=()=>finish(Error('转换器加载失败，请重试粘贴。'));
   worker.onmessage=({data})=>{
    if(data?.id!==serial)return;
    if(data.error){finish(Error(data.error));return;}
    if(typeof data.typst!=='string'||data.typst&&!/^\$ [\s\S]* \$$/.test(data.typst)){finish(Error('转换结果无效。'));return;}
    const body=data.typst.slice(2,-2);
    result+=!body?'':insideMath?body:pieces[index].display?'$ '+body+' $':'$'+body+'$';
    if(result.length>48000){finish(Error('转换结果过长，请拆分公式。'));return;}
    index++;next();
   };
   next();
  }catch(error){finish(error);}
 });
}
function transform(text,{doc,from,to,signal}){
 const left=context(doc,from),right=context(doc,to);
 if(left.protected||right.protected||left.math!==right.math)return null;
 const pieces=plan(text,left.math);if(!pieces)return null;
 if(text.length>24000||pieces.filter(p=>p.latex!==undefined).length>64)return Promise.reject(Error('粘贴内容过长，请每次粘贴少于 24,000 字符、64 个公式。'));
 return convert(pieces,left.math,signal);
}
window.BookTypstPaste={transform};
})();
