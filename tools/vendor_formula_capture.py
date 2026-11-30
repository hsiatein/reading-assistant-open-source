"""Fetch a pinned screenshot renderer; verify npm integrity, run no install scripts."""
import base64
import hashlib
import io
import json
from pathlib import Path
import tarfile
import urllib.request

VERSION='1.4.1'
URL=f'https://registry.npmjs.org/html2canvas/-/html2canvas-{VERSION}.tgz'
INTEGRITY='sha512-fPU6BHNpsyIhr8yyMpTLLxAbkaK8ArIBcmZIRiBLiDhjeqvXolaEmDGmELFuX9I4xDcaKKcJl+TKZLqruBbmWA=='

def vendor(raw):
    if 'sha512-'+base64.b64encode(hashlib.sha512(raw).digest()).decode()!=INTEGRITY:
        raise ValueError('html2canvas archive integrity mismatch')
    root=Path(__file__).resolve().parents[1]/'app/vendor/formula-capture'
    root.mkdir(parents=True,exist_ok=True)
    files={}
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as archive:
        info=json.load(archive.extractfile('package/package.json'))
        assert info['version']==VERSION and info['license']=='MIT'
        for source,target in [('dist/html2canvas.min.js',f'html2canvas-{VERSION}.min.js'),('LICENSE','LICENSE.txt')]:
            content=archive.extractfile('package/'+source).read()
            (root/target).write_bytes(content)
            files[target]={'bytes':len(content),'sha256':hashlib.sha256(content).hexdigest()}
    (root/'source.json').write_text(json.dumps({'name':'html2canvas','version':VERSION,'license':'MIT',
        'repository':'https://github.com/niklasvh/html2canvas','tarball':URL,'integrity':INTEGRITY,'files':files},indent=2)+'\n',encoding='utf-8')
    print(json.dumps(files,indent=2))

if __name__=='__main__':
    with urllib.request.urlopen(URL,timeout=30) as response:vendor(response.read())
