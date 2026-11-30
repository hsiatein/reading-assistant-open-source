"""Vendor the original binji/wasm-clang Clang/LLD build at a fixed Git commit.

The upstream binaries are LLVM/Clang 8.0.1, not a current LLVM release.
Git blob IDs pin upstream bytes; SHA-256 pins the distributed compressed assets.
"""
import concurrent.futures
import gzip
import hashlib
import json
from pathlib import Path
import urllib.request

COMMIT='648c4a89997a351eef75cdaec3ef5b89d4937dec'
VERSION='8.0.1-648c4a8'
BASE='https://raw.githubusercontent.com/binji/wasm-clang/'+COMMIT+'/'
ROOT=Path(__file__).resolve().parents[1]
DEST=ROOT/'app/vendor/clang'/VERSION
FILES={
 'clang':('clang.wasm','3c0910b3ed586e50c5a7d8d597db94bb80991db7'),
 'lld':('lld.wasm','c1f29067d9b35cc8a5ca3c921cae419e36f99596'),
 'memfs':('memfs.wasm','21455235f3d627e9f749223c29ae0c454855fd40'),
 'sysroot.tar':('sysroot.tar','29235cde546a96dd14ad09a77e6d6dbac0c7d1af'),
 'shared.js':('shared.js','2304ea301c2e1f1cf132340116ca9d5829c187cf'),
 'LICENSE':('LICENSE','d645695673349e3947e8e5ae42332d0ac3164cd7'),
 'LICENSE.llvm':('LICENSE.llvm','24806ab4c9eb291db4d28e159901f7a0901b9fd1'),
}
LICENSE_SOURCES={
 'libcxx-LICENSE.txt':'https://raw.githubusercontent.com/llvm/llvm-project/llvmorg-8.0.1/libcxx/LICENSE.TXT',
 'libcxxabi-LICENSE.txt':'https://raw.githubusercontent.com/llvm/llvm-project/llvmorg-8.0.1/libcxxabi/LICENSE.TXT',
 'compiler-rt-LICENSE.txt':'https://raw.githubusercontent.com/llvm/llvm-project/llvmorg-8.0.1/compiler-rt/LICENSE.TXT',
 **{name:'https://raw.githubusercontent.com/WebAssembly/wasi-libc/8e8cc34aadefb45955e706503fe70f582b3e3606/'+path for name,path in {
     'wasi-libc-LICENSE.txt':'LICENSE','wasi-components-LICENSE.txt':'basics/LICENSE',
     'cloudlibc-LICENSE.txt':'libc-bottom-half/cloudlibc/LICENSE','musl-COPYRIGHT.txt':'libc-top-half/musl/COPYRIGHT'}.items()}
}

def licenses():
    target=DEST/'licenses';target.mkdir(exist_ok=True)
    result={}
    for name,url in LICENSE_SOURCES.items():
        with urllib.request.urlopen(url,timeout=30) as response:data=response.read()
        (target/name).write_bytes(data);result[name]={'source':url,'sha256':hashlib.sha256(data).hexdigest()}
    (target/'sources.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
def download(item):
    name,(target,expected)=item
    with urllib.request.urlopen(BASE+name,timeout=120) as r:data=r.read()
    blob=hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
    if blob!=expected:raise RuntimeError('Upstream Git blob mismatch: '+name)
    compressed=target.endswith(('.wasm','.tar'))
    payload=gzip.compress(data,compresslevel=9,mtime=0) if compressed else data
    stored=target+('.gz' if compressed else '')
    (DEST/stored).write_bytes(payload)
    print(f'{target}: {len(payload):,} transfer bytes / {len(data):,} decoded bytes',flush=True)
    return target,dict(file=stored,sha256=hashlib.sha256(payload).hexdigest(),decoded_sha256=hashlib.sha256(data).hexdigest(),bytes=len(payload),decoded_bytes=len(data),gzip=compressed,git_blob=blob)
def main():
    DEST.mkdir(parents=True,exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(3) as pool:files=dict(pool.map(download,FILES.items()))
    (DEST/'manifest.json').write_text(json.dumps(dict(version=VERSION,compiler='LLVM/Clang 8.0.1',commit=COMMIT,source=BASE,files=files),indent=2)+'\n',encoding='utf-8')
    licenses()
    print('Runtime transfer:',sum(v['bytes'] for k,v in files.items() if not k.startswith('LICENSE')))
if __name__=='__main__':main()
