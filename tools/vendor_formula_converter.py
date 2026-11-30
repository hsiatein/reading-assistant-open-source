"""Vendor the pinned Apache-2.0 formula converter without running npm scripts."""
import base64
import hashlib
import io
import json
from pathlib import Path
import tarfile
import urllib.request

VERSION = '0.6.2'
URL = f'https://registry.npmjs.org/tex2typst/-/tex2typst-{VERSION}.tgz'
INTEGRITY = 'sha512-KQwpKUZ3kWI/cBEChFhVPJJV5/61R2Eb0epL6AGlQTKdto4OZer9wX4F2mbTsThVJPeLP4Ax0CkUk23IdcgnGQ=='


def vendor(raw):
    if 'sha512-'+base64.b64encode(hashlib.sha512(raw).digest()).decode()!=INTEGRITY:
        raise ValueError('tex2typst archive integrity mismatch')
    root=Path(__file__).resolve().parents[1]/'app/vendor/formula-converter'
    root.mkdir(parents=True,exist_ok=True)
    files={}
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as archive:
        info=json.load(archive.extractfile('package/package.json'))
        assert info['version']==VERSION and info['license']=='Apache-2.0'
        for source,target in [('dist/tex2typst.min.js',f'tex2typst-{VERSION}.min.js'),('LICENSE','LICENSE.txt')]:
            content=archive.extractfile('package/'+source).read()
            (root/target).write_bytes(content)
            files[target]={'bytes':len(content),'sha256':hashlib.sha256(content).hexdigest()}
    (root/'source.json').write_text(json.dumps({'name':'tex2typst','version':VERSION,'license':'Apache-2.0',
        'repository':'https://github.com/qwinsi/tex2typst','tarball':URL,'integrity':INTEGRITY,'files':files},indent=2)+'\n',encoding='utf-8')
    print(json.dumps(files,indent=2))


if __name__=='__main__':
    with urllib.request.urlopen(URL,timeout=30) as response:
        vendor(response.read())
