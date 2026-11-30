import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
await build({entryPoints:[path.join(root,'rust-browser-worker.js')],bundle:true,minify:false,format:'iife',target:['es2022'],outfile:path.resolve(root,'../app/vendor/rust-browser-worker.js'),legalComments:'eof'});
