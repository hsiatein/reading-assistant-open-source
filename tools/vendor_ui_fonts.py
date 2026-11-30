"""Vendor OFL Chinese webfonts; optionally install user-supplied Riot fonts as runtime data."""
import argparse
import base64
import hashlib
import io
import json
import re
import tarfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
URL = 'https://registry.npmjs.org/@fontsource-variable/noto-serif-sc/-/noto-serif-sc-5.3.0.tgz'
INTEGRITY = '7LcN2NEf4HDjoSkGWc79WqDDyMK8JvSPdA/gsHjJpZ8l9A9mcK/GQTazp3klmkBwJooy0eqeNvlmaZFXPupHrA=='

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--noto-archive', type=Path)
    parser.add_argument('--riot-archive', type=Path)
    parser.add_argument('--private-font-dir', type=Path, default=ROOT/'.state/ui-fonts')
    args = parser.parse_args()
    data = args.noto_archive.read_bytes() if args.noto_archive else urllib.request.urlopen(URL, timeout=60).read()
    if base64.b64encode(hashlib.sha512(data).digest()).decode() != INTEGRITY:
        raise ValueError('Noto Serif SC archive integrity mismatch')
    target = ROOT/'app/vendor/fonts'
    target.mkdir(parents=True, exist_ok=True)
    files = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        css = archive.extractfile('package/wght.css').read().decode()
        names = re.findall(r'url\(\./files/([^()]+)\)', css)
        for name in names:
            if not re.fullmatch(r'noto-serif-sc-[a-z0-9-]+\.woff2', name):
                raise ValueError('Unexpected font filename')
            raw = archive.extractfile('package/files/'+name).read()
            (target/name).write_bytes(raw)
            files[name] = hashlib.sha256(raw).hexdigest()
        (target/'noto-serif-sc.css').write_text(css.replace('./files/', '/_assist/assets/ui-fonts/'), encoding='utf-8', newline='\n')
        (target/'NotoSerifSC-OFL.txt').write_bytes(archive.extractfile('package/LICENSE').read())
    (target/'source.json').write_text(json.dumps({'package':'@fontsource-variable/noto-serif-sc','version':'5.3.0',
        'url':URL,'integrity':'sha512-'+INTEGRITY,'license':'OFL-1.1','sha256':files},indent=2)+'\n',encoding='utf-8')
    print('Vendored',len(files),'OFL font slices; loaded by Unicode range on demand.')
    if args.riot_archive:
        args.private_font_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(args.riot_archive) as archive:
            for family, prefix, weights in [('Beaufort','Fonts_Package/BeaufortForLoL-OTF/BeaufortforLOL-',('Regular','Medium','Bold')),
                                            ('Spiegel','Fonts_Package/Spiegel-OTF/Spiegel-',('Regular','SemiBold','Bold'))]:
                for weight in weights:
                    (args.private_font_dir/(family+'-'+weight+'.otf')).write_bytes(archive.read(prefix+weight+'.otf'))
        print('Installed six optional Riot font files into runtime data, outside public source.')

if __name__ == '__main__':
    main()
