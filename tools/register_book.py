"""Register a trusted HTML book/site in config/books.local.json, without contacting it."""
import argparse,json,re,shutil,time
from pathlib import Path
from urllib.parse import urlsplit

def register(path,slug,title,upstream,adapter='mdbook'):
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,79}',slug):raise ValueError('id must contain lowercase letters, digits or hyphens')
    url=urlsplit(upstream)
    if url.scheme not in ('http','https') or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise ValueError('Use an HTTP(S) origin/base path without credentials, query or fragment')
    rows=json.loads(path.read_text(encoding='utf-8')) if path.exists() else []
    row={'id':slug,'title':title,'upstream':upstream.rstrip('/')}
    if adapter!='mdbook':row['adapter']=adapter
    old=next((r for r in rows if r['id']==slug),None)
    if old==row:return False
    if old:raise ValueError('This id already exists with different settings; edit the registry explicitly')
    path.parent.mkdir(parents=True,exist_ok=True)
    if path.exists():shutil.copyfile(path,path.with_name(path.name+'.backup-'+str(time.time_ns())))
    rows.append(row);part=path.with_suffix('.part');part.write_text(json.dumps(rows,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');part.replace(path)
    return True

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--registry',type=Path,default=Path(__file__).resolve().parents[1]/'config/books.local.json')
    parser.add_argument('--id',required=True);parser.add_argument('--title',required=True);parser.add_argument('--upstream',required=True)
    parser.add_argument('--adapter',choices=['mdbook','mkdocs-external'],default='mdbook')
    args=parser.parse_args()
    try:changed=register(args.registry,args.id,args.title,args.upstream,args.adapter)
    except (ValueError,OSError) as e:parser.error(str(e))
    print('Registered. Set BOOK_REGISTRY_FILE=books.local.json in .env and restart assistant.' if changed else 'Already registered.')
