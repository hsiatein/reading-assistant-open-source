"""Fetch fixed upstream Rust WASM artifacts; verify before extracting exact members.

Requires bsdtar with zstd support (Windows tar.exe), or GNU tar + zstd.
This vendors prebuilt experimental compiler artifacts, not an official Rust release.
"""
import concurrent.futures
import gzip
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import urllib.request

ROOT=Path(__file__).resolve().parents[1]
VERSION='weblings-test7-d0cd7a9'
COMMIT='d0cd7a9f3af7d8249b3948ac0e19d2afc0d01633'
BASE='https://github.com/AngelOnFira/wasm-rustc/releases/download/artifacts-test-7/'
DEST=ROOT/'app/vendor/rust'/VERSION
ARTIFACTS={
 'rustc-wasm.tar.zst':('a96f6d53afff3c95d6387def27f6ddb53a02575679dc6c981d60797c32dcd022','rustc/rustc.wasm'),
 'wasip1-sysroot.tar.zst':('4eedff7b0cd4330bfe226734b67751a97fac5572ac55392e93f9d3e4886a277d','rustc/sysroot-wasip1.bundle'),
}
SHIM={
 'debug.js':'bba3e42cc17b2d8ceb9fa337bb1482c358864421',
 'fd.js':'28382033801bad9ed6a6ff2d09fe2b5c4affd487',
 'fs_mem.js':'230a3a1e887c42f8be4b64aeb42604bd2823ab1f',
 'wasi.js':'2e0f610121bb58e667b283a8102773ec0d272be6',
 'wasi_defs.js':'73156d7e1526a819c4942ce9aecfea66feb7bf20',
}
def fetch(url):
    with urllib.request.urlopen(url,timeout=180) as response:return response.read()
def sha(data):return hashlib.sha256(data).hexdigest()
def main():
    DEST.mkdir(parents=True,exist_ok=True)
    files={}
    with tempfile.TemporaryDirectory(prefix='reader-rust-') as folder:
        def asset(item):
            name,(expected,member)=item;data=fetch(BASE+name)
            if sha(data)!=expected:raise RuntimeError('Rust archive checksum mismatch: '+name)
            archive=Path(folder)/name;archive.write_bytes(data)
            raw=subprocess.run(['tar','-xOf',str(archive),member],check=True,stdout=subprocess.PIPE).stdout
            target=Path(member).name;payload=gzip.compress(raw,compresslevel=9,mtime=0)
            (DEST/(target+'.gz')).write_bytes(payload)
            return target,dict(file=target+'.gz',sha256=sha(payload),decoded_sha256=sha(raw),bytes=len(payload),decoded_bytes=len(raw),gzip=True)
        with concurrent.futures.ThreadPoolExecutor(2) as pool:files=dict(pool.map(asset,ARTIFACTS.items()))
    (DEST/'wasi').mkdir(exist_ok=True)
    for name,expected in SHIM.items():
        data=fetch('https://raw.githubusercontent.com/AngelOnFira/weblings/'+COMMIT+'/app/public/vendor/browser_wasi_shim/'+name)
        if hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()!=expected:raise RuntimeError('WASI shim checksum mismatch: '+name)
        (DEST/'wasi'/name).write_bytes(data)
    (DEST/'manifest.json').write_text(json.dumps(dict(version=VERSION,compiler='rustc 1.96.0-dev',backend='Cranelift 0.130.0 + clif2wasm + riwl',source='https://github.com/AngelOnFira/weblings',commit=COMMIT,tag='artifacts-test-7',archives={n:h for n,(h,_) in ARTIFACTS.items()},shim_git_blobs=SHIM,files=files),indent=2)+'\n',encoding='utf-8')
    # Existing license files are retained when regenerating the executable assets.
    print('Rust runtime transfer bytes:',sum(item['bytes'] for item in files.values()))
if __name__=='__main__':main()
