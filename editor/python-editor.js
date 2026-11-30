import {basicSetup} from 'codemirror';
import {EditorState,StateField,StateEffect,Compartment,Prec} from '@codemirror/state';
import {EditorView,Decoration,GutterMarker,gutter,keymap,hoverTooltip,tooltips} from '@codemirror/view';
import {python} from '@codemirror/lang-python';
import {c,cpp} from '@codemirror/legacy-modes/mode/clike';
import {julia} from '@codemirror/legacy-modes/mode/julia';
import {rust} from '@codemirror/legacy-modes/mode/rust';
import {mathematica} from '@codemirror/legacy-modes/mode/mathematica';
import {javascript,typescript} from '@codemirror/legacy-modes/mode/javascript';
import {typst} from './typst-mode.js';
import {asyncPaste} from './async-paste.js';
import {indentUnit,syntaxTree,StreamLanguage} from '@codemirror/language';
import {indentWithTab,insertNewlineAndIndent} from '@codemirror/commands';
import {autocompletion,startCompletion,acceptCompletion,completionStatus,closeCompletion,completionKeymap,snippet,nextSnippetField,prevSnippetField} from '@codemirror/autocomplete';
import {setDiagnostics} from '@codemirror/lint';

const debugEffect=StateEffect.define();
const debugField=StateField.define({
  create:()=>({breaks:[],line:null,locked:false}),
  update(value,tr){
    let next=tr.docChanged?{...value,breaks:[...new Set(value.breaks.map(p=>tr.newDoc.lineAt(tr.changes.mapPos(p,1)).from))],line:null}:value;
    for(const e of tr.effects)if(e.is(debugEffect))next=e.value;
    return next;
  },
  provide:field=>EditorView.decorations.from(field,data=>data.line===null?Decoration.none:Decoration.set([Decoration.line({class:'ba-cm-current'}).range(data.line)]))
});

class BreakMarker extends GutterMarker{
  constructor(line,on,locked){super();this.line=line;this.on=on;this.locked=locked;}
  eq(other){return this.line===other.line&&this.on===other.on&&this.locked===other.locked;}
  toDOM(){const b=document.createElement('button');b.type='button';b.className='ba-cm-break'+(this.on?' is-set':'');b.textContent=this.on?'●':'·';b.disabled=this.locked;b.setAttribute('aria-label',`第 ${this.line} 行${this.on?'，已设断点':'，设置断点'}`);b.setAttribute('aria-pressed',String(this.on));return b;}
}

function create(options){
  const {parent,textarea,request,onChange,onBreakpoints,onRun}=options;
  const signature=options.signature||document.getElementById('ba-python-signature'),intelStatus=options.intelStatus||document.getElementById('ba-python-intel-status');
  const label=options.languageName||'Python',intelligence=options.intelligence||'Jedi';
  const readOnly=new Compartment();let silent=false,disposed=false,signatureTimer,lintTimer,lastReadOnly=false;
  const pending=new Map();
  const pasted=asyncPaste(options);
  // Keep only the latest request per feature, and prioritize completion over passive checks.
  let chain=Promise.resolve();
  async function analyze(kind,state,pos){
    const token={};pending.set(kind,token);
    const task=async()=>{
      if(disposed||pending.get(kind)!==token)return null;
      if(kind!=='complete'&&pending.has('complete'))return null;
      const line=state.doc.lineAt(pos),column=[...line.text.slice(0,pos-line.from)].length;
      try{const data=await request(kind,state.doc.toString(),line.number,column);if(data.unavailable&&data.detail&&!disposed)intelStatus.textContent=data.detail;return pending.get(kind)===token&&!data.unavailable?data:null;}
      catch{return null;}
      finally{if(pending.get(kind)===token)pending.delete(kind);}
    };
    const result=chain.then(task,task);chain=result.catch(()=>{});return result;
  }
  function offset(doc,line,column){const l=doc.line(Math.max(1,Math.min(doc.lines,line)));return Math.min(l.to,l.from+[...l.text].slice(0,column).join('').length);}
  function toggle(view,line){if(options.debugger===false)return false;const d=view.state.field(debugField);if(d.locked)return false;const pos=view.state.doc.line(line).from;const next=d.breaks.includes(pos)?d.breaks.filter(p=>p!==pos):[...d.breaks,pos].sort((a,b)=>a-b);view.dispatch({effects:debugEffect.of({...d,breaks:next})});onBreakpoints(next.map(p=>view.state.doc.lineAt(p).number));return true;}
  function textNode(tag,text){const el=document.createElement(tag);el.textContent=text;return el;}
  async function complete(context){
    const word=context.matchBefore(/[\\\p{L}\p{N}_!]*$/u),before=context.state.sliceDoc(Math.max(0,context.pos-1),context.pos);
    if(!context.explicit&&!word?.text&&before!=='.'&&!(['rust','rustwasm'].includes(options.language)&&before===':')&&!(options.language==='typst'&&'#(<,:/@"'.includes(before)))return null;
    const node=syntaxTree(context.state).resolveInner(context.pos,-1);
    if(!context.explicit&&/Comment|String/.test(node.name))return null;
    const original=context.state.doc.toString();const data=await analyze('complete',context.state,context.pos);
    if(context.aborted||!data||view.state.doc.toString()!==original)return null;
    const from=word?.from??context.pos;
    const kinds={function:'function',class:'class',module:'namespace',instance:'variable',param:'variable',statement:'variable',keyword:'keyword'};
    intelStatus.textContent=data.items.length?'智能提示已就绪':'当前位置没有候选项';
    if(options.language==='typst')return {from,filter:false,options:data.items.map(item=>({label:item.label,type:kinds[item.type]||'variable',detail:item.detail,info:item.doc||undefined,apply:(v,completion,a,b)=>{
      if(v.state.doc.toString()!==original){startCompletion(v);return;}
      if(item.range){a=offset(v.state.doc,item.range.from.line,item.range.from.column);b=offset(v.state.doc,item.range.to.line,item.range.to.column);}
      const text=item.insertText??item.label;
      if(item.snippet)snippet(text.replace(/\$(\d+)(?!\d)/g,(_,n)=>'${'+(n==='0'?'999':n)+'}').replace(/\$\{0(?=[:}])/g,'${999'))(v,completion,a,b);
      else v.dispatch({changes:{from:a,to:b,insert:text},selection:{anchor:a+text.length}});
    }}))};
    return {from,options:data.items.map(item=>({label:item.label,type:kinds[item.type]||'variable',detail:item.detail,apply:item.insertText||item.label})),validFor:/^[\\\p{L}\p{N}_!]*$/u};
  }
  async function showSignature(explicit=false){
    if(options.focusedAnalysis&&!explicit&&!view.hasFocus)return;
    const state=view.state,pos=state.selection.main.head,doc=state.doc.toString();
    if(!explicit&&!state.sliceDoc(Math.max(0,pos-1200),pos).includes(options.language==='wolfram'?'[':'(')){signature.hidden=true;return;}
    const data=await analyze('signature',state,pos);
    if(disposed||view.state.doc.toString()!==doc||view.state.selection.main.head!==pos)return;
    signature.replaceChildren();signature.hidden=!data?.signatures?.length;
    for(const item of data?.signatures||[]){const code=textNode('code',item.label),p=textNode('p',item.active===null?'':`当前参数：${item.parameters[item.active]||item.active+1}`);signature.append(code,p);if(item.doc)signature.append(textNode('small',item.doc.split('\n').filter(Boolean).slice(0,2).join(' ')));}
    if(explicit&&!data?.signatures?.length)intelStatus.textContent='将光标放在函数调用的括号内查看参数。';
  }
  async function lint(){
    if(options.focusedAnalysis&&!view.hasFocus)return;
    const state=view.state,doc=state.doc.toString(),data=await analyze('diagnostics',state,0);
    if(disposed||view.state.doc.toString()!==doc||!data)return;
    const diagnostics=(data.diagnostics||[]).map(d=>{const from=offset(state.doc,d.line,d.column);return {from,to:Math.max(from,offset(state.doc,d.end_line,d.end_column)),message:d.message,severity:d.severity,source:label};});
    view.dispatch(setDiagnostics(view.state,diagnostics));intelStatus.textContent=diagnostics.length?`代码错误：第 ${data.diagnostics[0].line} 行 · ${diagnostics[0].message}`:'IntelliSense · '+intelligence+' · 未发现问题';
  }
  async function definition(){const state=view.state,doc=state.doc.toString(),data=await analyze('definition',state,state.selection.main.head);if(disposed||view.state.doc.toString()!==doc)return;const target=data?.targets?.[0];if(target){const pos=offset(view.state.doc,target.line,target.column);view.dispatch({selection:{anchor:pos},effects:EditorView.scrollIntoView(pos,{y:'center'})});view.focus();intelStatus.textContent=`定义：${target.name} · 第 ${target.line} 行`;}else intelStatus.textContent='本页没有找到定义；外部库可悬停查看说明。';}
  const breakGutter=gutter({class:'ba-cm-break-gutter',lineMarker:(view,line)=>{const d=view.state.field(debugField);return new BreakMarker(view.state.doc.lineAt(line.from).number,d.breaks.includes(line.from),d.locked);},lineMarkerChange:update=>update.startState.field(debugField)!==update.state.field(debugField),domEventHandlers:{mousedown:(view,line,event)=>{event.preventDefault();return toggle(view,view.state.doc.lineAt(line.from).number);}}});
  const view=new EditorView({parent,state:EditorState.create({doc:textarea.value,extensions:[
    basicSetup,options.language==='typst'?StreamLanguage.define(typst):['c','cpp'].includes(options.language)?StreamLanguage.define(options.language==='c'?c:cpp):options.language==='typescript'?StreamLanguage.define(typescript):options.language==='javascript'?StreamLanguage.define(javascript):options.language==='wolfram'?StreamLanguage.define(mathematica):options.language==='julia'?StreamLanguage.define(julia):['rust','rustwasm'].includes(options.language)?StreamLanguage.define(rust):python(),indentUnit.of('    '),debugField,options.debugger===false?[]:breakGutter,readOnly.of(EditorState.readOnly.of(false)),
    autocompletion({override:[complete],defaultKeymap:false,activateOnTyping:true,activateOnTypingDelay:220,maxRenderedOptions:40}),
    hoverTooltip(async(view,pos)=>{const state=view.state,doc=state.doc.toString();const data=await analyze('hover',state,pos);if(disposed||view.state.doc.toString()!==doc||!data?.info?.length)return null;return {pos,above:true,create(){const dom=document.createElement('div');dom.className='ba-python-hover';for(const info of data.info){dom.append(textNode('strong',info.label));if(info.doc)dom.append(textNode('pre',info.doc));}return {dom};}};},{hoverTime:600}),
    tooltips({parent:options.tooltipParent||document.getElementById('ba-feature-python')}),
    Prec.highest(keymap.of([
      {key:'Enter',run:v=>{closeCompletion(v);insertNewlineAndIndent(v);return true;}},
      {key:'Tab',run:v=>acceptCompletion(v)||nextSnippetField(v)||indentWithTab.run(v),shift:v=>prevSnippetField(v)||indentWithTab.shift(v)},
      {key:'Mod-Space',run:startCompletion},{key:'Mod-Shift-Space',run:()=>{showSignature(true);return true;}},
      {key:'F12',run:()=>{definition();return true;}},{key:'Mod-Enter',run:()=>{onRun();return true;}},
      ...(options.onAdvance?[{key:'Shift-Enter',run:()=>{options.onAdvance();return true;}}]:[]),
      {key:'Escape',run:v=>{if(completionStatus(v.state)){closeCompletion(v);return true;}if(!signature.hidden){signature.hidden=true;return true;}return false;}},
      ...completionKeymap.filter(binding=>binding.key!=='Enter')
    ])),
    EditorView.contentAttributes.of({'aria-label':label+' 代码编辑器','spellcheck':'false','autocapitalize':'off'}),
    EditorView.domEventHandlers({focus(){if(options.focusedAnalysis){clearTimeout(lintTimer);lintTimer=setTimeout(lint,600);}},paste(event,view){return pasted.paste(event,view);},mousedown(event,view){const line=event.target.closest?.('.cm-lineNumbers .cm-gutterElement');if(!line)return false;const n=Number(line.textContent);if(Number.isInteger(n)&&n>=1&&n<=view.state.doc.lines){event.preventDefault();return toggle(view,n);}return false;}}),
    EditorView.updateListener.of(update=>{
      pasted.update(update);
      if(update.docChanged&&!silent){const doc=update.state.doc.toString(),breakpoints=update.state.field(debugField).breaks.map(p=>update.state.doc.lineAt(p).number);queueMicrotask(()=>{if(!disposed)onChange(doc,breakpoints);});}
      if(update.docChanged||update.selectionSet){clearTimeout(signatureTimer);signatureTimer=setTimeout(()=>showSignature(),450);}
      if(update.docChanged){clearTimeout(lintTimer);lintTimer=setTimeout(lint,1100);}
    }),
    EditorView.theme({
      '&':{height:'100%',fontSize:'13px'},
      '.cm-scroller':{fontFamily:'Consolas, "Cascadia Mono", monospace',lineHeight:'22px',overflow:'auto'},
      '.cm-content':{padding:'10px 0'},'.cm-line':{padding:'0 12px'},
      '.cm-gutters':{backgroundColor:'#f3f5f0',color:'#8a978d',borderRight:'1px solid #e6ebe1'},
      // CodeMirror paints selections underneath line backgrounds: keep both overlays translucent.
      '.cm-activeLine':{backgroundColor:'rgba(45,109,96,0.045)'},
      '.ba-cm-current':{backgroundColor:'rgba(244,183,64,0.16)',boxShadow:'inset 3px 0 #d4a326'},
      '.cm-selectionBackground':{backgroundColor:'#d4e0ec !important'},
      '&.cm-focused .cm-selectionBackground':{backgroundColor:'#a8cff4 !important'},
      '&.cm-focused':{outline:'2px solid #218a7b',outlineOffset:'-2px'}
    })
  ]})});
  // Breakpoint buttons must remain accessible despite CodeMirror's decorative gutter default.
  view.dom.querySelector('.cm-gutters')?.removeAttribute('aria-hidden');
  parent.classList.add('ba-cm-mounted');textarea.hidden=true;
  const tools={
    insert(text){const range=view.state.selection.main;view.dispatch({changes:{from:range.from,to:range.to,insert:text},selection:{anchor:range.from+text.length}});},
    sync(data){
      const nextDoc=textarea.value;const change=nextDoc!==view.state.doc.toString();
      const text=change?EditorState.create({doc:nextDoc}).doc:view.state.doc;
      const bps=data.breakpoints.filter(n=>n>=1&&n<=text.lines).map(n=>text.line(n).from),line=data.currentLine&&data.currentLine<=text.lines?text.line(data.currentLine).from:null;
      const old=view.state.field(debugField),effects=[];
      if(change||JSON.stringify(old.breaks)!==JSON.stringify(bps)||old.line!==line||old.locked!==data.breakpointsLocked)effects.push(debugEffect.of({breaks:bps,line,locked:data.breakpointsLocked}));
      if(lastReadOnly!==data.readOnly){lastReadOnly=data.readOnly;effects.push(readOnly.reconfigure(EditorState.readOnly.of(data.readOnly)));}
      if(effects.length||change){if(data.readOnly)pasted.cancel();silent=true;try{view.dispatch({...(change?{changes:{from:0,to:view.state.doc.length,insert:nextDoc}}:{}),effects});}finally{silent=false;}}
    },
    reveal(line){if(line>=1&&line<=view.state.doc.lines)view.dispatch({effects:EditorView.scrollIntoView(view.state.doc.line(line).from,{y:'nearest'})});},
    focus(){view.focus();},complete(){view.focus();startCompletion(view);},signature(){view.focus();showSignature(true);},definition(){definition();},
    diagnostics(){lint();},
    destroy(){disposed=true;pasted.cancel();clearTimeout(signatureTimer);clearTimeout(lintTimer);view.destroy();}
  };
  lintTimer=setTimeout(lint,400);intelStatus.textContent='IntelliSense · '+intelligence;return tools;
}
window.BookPythonEditor={create};
