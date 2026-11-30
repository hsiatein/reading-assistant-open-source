// Compiler and language service only. User source is never evaluated here.
import ts from 'typescript';

export function createTypeScriptService(libraries) {
  const options={target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,strict:true,
    noEmitOnError:true,skipLibCheck:true,lib:['lib.es2022.d.ts'],types:[],ignoreDeprecations:'6.0'};
  const current='/cell.ts';let files={},revision=0;
  const host={getCompilationSettings:()=>options,getCurrentDirectory:()=> '/',
    getDefaultLibFileName:()=>'/lib.es2022.d.ts',getScriptFileNames:()=>Object.keys(files),
    getScriptVersion:name=>name in files?String(revision):"0",getProjectVersion:()=>String(revision),
    getScriptSnapshot:name=>{const text=files[name]??libraries[name];return text===undefined?undefined:ts.ScriptSnapshot.fromString(text);},
    fileExists:name=>name in files||name in libraries,readFile:name=>files[name]??libraries[name],
    readDirectory:()=>[],directoryExists:()=>true,useCaseSensitiveFileNames:()=>true,getNewLine:()=> '\n'};
  const service=ts.createLanguageService(host,ts.createDocumentRegistry());
  const display=parts=>ts.displayPartsToString(parts||[]);
  function coordinate(source,pos){const p=source.getLineAndCharacterOfPosition(pos);return {line:p.line+1,column:[...source.text.slice(source.getPositionOfLineAndCharacter(p.line,0),pos)].length};}
  function diagnostics(source){
    const result=[...service.getSyntacticDiagnostics(current),...service.getSemanticDiagnostics(current)];
    function visit(node){
      if(ts.isImportDeclaration(node)||ts.isImportEqualsDeclaration(node)||ts.isExportDeclaration(node)||ts.isExportAssignment(node)||node.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)||ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword)
        result.push({start:node.getStart(source),length:Math.max(1,node.getWidth(source)),messageText:'浏览器 TypeScript 暂不支持 import/export、npm 或模块加载。',category:ts.DiagnosticCategory.Error,code:0});
      ts.forEachChild(node,visit);
    }
    visit(source);
    return result.slice(0,100).map(d=>{const start=Math.min(source.text.length,d.start||0),end=Math.min(source.text.length,start+(d.length||1));const a=coordinate(source,start),b=coordinate(source,end);return {...a,end_line:b.line,end_column:b.column,severity:'error',message:(d.code?'TS'+d.code+': ':'')+ts.flattenDiagnosticMessageText(d.messageText,'\n')};});
  }
  return function analyze({kind,code,line=1,column=0,context=[]}) {
    if(typeof code!=='string'||code.length>200000||context.length>100||context.reduce((n,c)=>n+c.length,0)>1000000)throw new Error('TypeScript 源码或内核上下文过大，请重启内核后分段运行。');
    files={'/runtime.d.ts':libraries['/runtime.d.ts'],[current]:code};
    context.forEach((source,i)=>files['/history'+i+'.ts']=source);revision++;
    const source=service.getProgram().getSourceFile(current),lines=code.split('\n'),row=Math.max(0,Math.min(lines.length-1,line-1));
    const pos=source.getPositionOfLineAndCharacter(row,Math.min(lines[row].length,[...lines[row]].slice(0,column).join('').length));
    if(kind==='diagnostics'||kind==='compile'){
      const errors=diagnostics(source);if(kind==='diagnostics')return {diagnostics:errors};
      if(errors.length)return {diagnostics:errors};
      const emit=service.getEmitOutput(current),js=emit.outputFiles.find(f=>f.name.endsWith('.js'));
      if(emit.emitSkipped||!js)throw new Error('TypeScript 编译未产生可运行代码。');
      return {diagnostics:[],source:js.text};
    }
    if(kind==='complete'){const data=service.getCompletionsAtPosition(current,pos,{includeCompletionsForModuleExports:false});return {items:(data?.entries||[]).slice(0,400).map(e=>({label:e.name,type:e.kind,detail:'TypeScript · '+e.kind}))};}
    if(kind==='hover'){const data=service.getQuickInfoAtPosition(current,pos);return {info:data?[{label:display(data.displayParts),doc:display(data.documentation)}]:[]};}
    if(kind==='signature'){const data=service.getSignatureHelpItems(current,pos,{});return {signatures:(data?.items||[]).slice(0,8).map(item=>({label:display(item.prefixDisplayParts)+item.parameters.map(p=>display(p.displayParts)).join(display(item.separatorDisplayParts))+display(item.suffixDisplayParts),parameters:item.parameters.map(p=>p.name),active:data.argumentIndex,doc:display(item.documentation)}))};}
    if(kind==='definition')return {targets:(service.getDefinitionAtPosition(current,pos)||[]).filter(d=>d.fileName===current).map(d=>({name:d.name,...coordinate(source,d.textSpan.start)}))};
    return {};
  };
}
