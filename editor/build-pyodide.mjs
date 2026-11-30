// Bundle upstream ESM into a classic worker loader, which also works in opaque
// sandboxed iframes. No upstream runtime source is modified.
import {build} from 'esbuild';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../app/vendor/pyodide/314.0.7/',import.meta.url));
await build({stdin:{contents:`import {loadPyodide} from './pyodide.mjs';
import createPyodideModule from './pyodide.asm.mjs';
self.loadReaderPyodide=options=>loadPyodide({...options,createPyodideModule});`,resolveDir:root,sourcefile:'reader-pyodide-loader.mjs'},bundle:true,format:'iife',target:['es2022'],minify:true,external:['node:*','ws'],define:{'import.meta.url':'self.location.href'},outfile:root+'reader-pyodide.js',legalComments:'eof'});
const file=root+'manifest.json',manifest=JSON.parse(readFileSync(file,'utf8'));
manifest.files['reader-pyodide.js']=createHash('sha256').update(readFileSync(root+'reader-pyodide.js')).digest('hex');
writeFileSync(file,JSON.stringify(manifest,null,2)+'\n');
