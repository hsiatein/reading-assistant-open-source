import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
await build({entryPoints:[path.join(root,'clang-worker.js')],bundle:true,minify:false,format:'iife',target:['es2020'],outfile:path.resolve(root,'../app/vendor/clang-worker.js'),legalComments:'eof'});
