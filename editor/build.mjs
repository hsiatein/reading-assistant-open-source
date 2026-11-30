import {build} from 'esbuild';
import {mkdirSync,readFileSync,writeFileSync,readdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
const out=path.resolve(root,'../app/vendor');mkdirSync(out,{recursive:true});
await build({entryPoints:[path.join(root,'python-editor.js')],bundle:true,minify:true,format:'iife',target:['es2020'],outfile:path.join(out,'python-editor.js'),legalComments:'eof'});
await build({entryPoints:[path.join(root,'browser-engine.js')],bundle:true,minify:false,format:'iife',target:['es2020'],outfile:path.join(out,'browser-engine.js'),legalComments:'eof'});
await import('./build-typescript.mjs');
await import('./build-clang.mjs');
await import('./build-rust-browser.mjs');
const licenses=[];
for(const entry of readdirSync(path.join(root,'node_modules'),{withFileTypes:true})){
  if(!entry.isDirectory()||entry.name.startsWith('.'))continue;
  const names=entry.name.startsWith('@')?readdirSync(path.join(root,'node_modules',entry.name)).map(n=>entry.name+'/'+n):[entry.name];
  for(const name of names){try{const info=JSON.parse(readFileSync(path.join(root,'node_modules',name,'package.json'),'utf8'));const license=readFileSync(path.join(root,'node_modules',name,'LICENSE'),'utf8');licenses.push(`${name} ${info.version}\n${license}`);}catch{}}
}
writeFileSync(path.join(out,'python-editor-LICENSE.txt'),licenses.join('\n\n----------\n\n'));
