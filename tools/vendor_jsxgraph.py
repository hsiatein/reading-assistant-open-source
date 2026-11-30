"""Vendor JSXGraph's pinned browser bundle under its MIT license; no npm scripts."""
import base64, hashlib, io, json, tarfile, urllib.request
from pathlib import Path

VERSION = '1.13.3'
URL = f'https://registry.npmjs.org/jsxgraph/-/jsxgraph-{VERSION}.tgz'
INTEGRITY = 'sha512-sUVTxB5mDPL5WIEeuo9nprymRymU1ojU2YDtpcK6JzcIe3DkxpQ/2uolGuJ3R0lH6tb3wCGY+1PgVhCVic6yjg=='

def vendor(raw):
    assert 'sha512-'+base64.b64encode(hashlib.sha512(raw).digest()).decode()==INTEGRITY
    root=Path(__file__).resolve().parents[1]/'app/vendor/visual'
    files={}
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as archive:
        for source,target in [('distrib/jsxgraphcore.js',f'jsxgraph-{VERSION}.js'),('LICENSE.MIT','JSXGraph-LICENSE.txt')]:
            member=archive.getmember('package/'+source)
            assert member.isfile()
            content=archive.extractfile(member).read()
            (root/target).write_bytes(content)
            files[target]={'bytes':len(content),'sha256':hashlib.sha256(content).hexdigest()}
    (root/'jsxgraph-source.json').write_text(json.dumps({'name':'jsxgraph','version':VERSION,'license':'MIT',
        'repository':'https://github.com/jsxgraph/jsxgraph','tarball':URL,'integrity':INTEGRITY,'files':files},indent=2)+'\n',encoding='utf-8')
    print(json.dumps(files,indent=2))

if __name__=='__main__':
    with urllib.request.urlopen(URL,timeout=60) as response:vendor(response.read())
