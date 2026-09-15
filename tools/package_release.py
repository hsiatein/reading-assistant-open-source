"""Package only reviewed source paths. Never walk runtime data or print detected secrets."""
import argparse,hashlib,ipaddress,json,re,zipfile
from pathlib import Path,PurePosixPath

ROOT=Path(__file__).resolve().parents[1]
FORBIDDEN={'.git','.state','.codex','.venv','node_modules','__pycache__','.runtime','cache','samples','reports','dist','private-backup'}
PATTERNS={
    'credential':re.compile(r'sk-(?:proj-)?[A-Za-z0-9_-]{24,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|"(?:access_token|refresh_token|id_token)"\s*:\s*"[^"\s]{12,}"'),
    'personal path':re.compile(r'[A-Za-z]:[/\\](?:Users|Programming)[/\\]|/home/(?!reader(?:/|\b))[A-Za-z0-9_-]+/'),
}

def check_file(rel,data):
    if rel.startswith('app/vendor/'):return [] # Public dependencies keep original copyright notices.
    text=data.decode('utf-8');issues=[name for name,pattern in PATTERNS.items() if pattern.search(text)]
    if not rel.startswith('tests/'):
        for token in re.findall(r'(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])',text):
            try:ip=ipaddress.ip_address(token)
            except ValueError:continue
            if ip.is_private and not (ip.is_loopback or ip.is_unspecified):issues.append('private network literal');break
    return issues

def collect(root=ROOT):
    manifest=json.loads((root/'release-files.json').read_text(encoding='utf-8'))
    if len(set(manifest))!=len(manifest):raise ValueError('Duplicate manifest path')
    files=[];failures=[]
    for rel in sorted(manifest):
        path=PurePosixPath(rel)
        if path.is_absolute() or '..' in path.parts or set(path.parts)&FORBIDDEN or '\\' in rel:raise ValueError('Disallowed manifest path')
        target=root/path
        if not target.is_file() or any(p.is_symlink() for p in [target,*target.parents]):raise ValueError('Missing or linked release file: '+rel)
        if not target.resolve().is_relative_to(root.resolve()):raise ValueError('Path outside source root')
        if target.suffix.lower() in {'.wav','.mp3','.mp4','.pth','.ckpt','.safetensors','.sqlite3','.db'}:raise ValueError('Runtime/media file in manifest: '+rel)
        if rel=='voice/profile.json' or target.name=='auth.json' or (target.name.startswith('.env') and target.name!='.env.example') or '.local.' in target.name:raise ValueError('Private config in manifest')
        data=target.read_bytes();problems=check_file(rel,data)
        if problems:failures.append({'file':rel,'categories':problems})
        files.append((rel,data))
    if failures:raise ValueError('Release scan failed (values withheld): '+json.dumps(failures))
    return files

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--check',action='store_true');args=parser.parse_args()
    files=collect()
    if args.check:print(f'Source scan passed: {len(files)} reviewed files.');raise SystemExit()
    output=ROOT/'dist';output.mkdir(exist_ok=True);target=output/'reading-assistant-source.zip'
    with zipfile.ZipFile(target,'w',zipfile.ZIP_DEFLATED) as archive:
        for rel,data in files:
            info=zipfile.ZipInfo('reading-assistant/'+rel,date_time=(2026,9,15,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;info.external_attr=0o100644<<16;archive.writestr(info,data)
    sha=hashlib.sha256(target.read_bytes()).hexdigest();target.with_suffix('.zip.sha256').write_text(sha+'  '+target.name+'\n',encoding='utf-8');print(f'{len(files)} files; SHA-256 {sha}')
