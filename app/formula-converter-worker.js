/* Parser runs off the UI thread; host terminates slow or superseded requests. */
'use strict';
self.window=self; // Upstream's unmodified browser bundle exports to window.
importScripts('./tex2typst-0.6.2.min.js');
// TeX's cases array gives conditions a column gap; retain it in native Typst.
function spaceCaseConditions(code){
 const tokens=code.match(/"(?:\\.|[^"\\])*"|[a-zA-Z_][\w.]*|[\s\S]/g)||[],stack=[];let previous='',result='';
 for(const token of tokens){
  if(token==='(')stack.push(previous==='cases'?'cases':'group');
  else if(token==='[')stack.push('group');
  else if(token===')'||token===']')stack.pop();
  result+=token==='&'&&stack.at(-1)==='cases'?'& quad':token;
  if(token.trim())previous=token;
 }
 return result;
}
self.onmessage=({data})=>{
 const {id,latex}=data||{};
 try{
  if(!Number.isSafeInteger(id)||typeof latex!=='string'||latex.length>24000)throw Error('公式过长或输入无效。');
  let text=latex.trim();
  for(const [left,right] of [['$$','$$'],['\\[','\\]'],['\\(','\\)'],['$','$']]){
   if(text.startsWith(left)&&text.endsWith(right)&&text.length>=left.length+right.length){text=text.slice(left.length,-right.length).trim();break;}
  }
  const customTexMacros=Object.fromEntries(['tanh','sinh','cosh','coth','sech','csch'].map(name=>['\\'+name,'\\operatorname{'+name+'}']));
  // A final TeX row terminator is legal, but the converter can emit a bare
  // Typst line break inside display(...) for nested arrays. Drop only that
  // terminator, never separators between actual rows or any cell content.
  text=text.replace(/\\\\\s*(?=\\end\{(?:array|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|aligned|cases)\})/g,'');
  const converted=text?spaceCaseConditions(self.tex2typst(text,{nonStrict:false,customTexMacros})):'';
  if(converted.length>48000)throw Error('转换结果过长，请拆分公式。');
  self.postMessage({id,typst:converted?'$ '+converted+' $':''});
 }catch(error){self.postMessage({id,error:String(error.message||error).slice(0,500)});}
};
