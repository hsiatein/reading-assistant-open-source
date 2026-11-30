"""Compile a single exercise inside its own document root and offline worker uid."""
import base64
import json
import re
import subprocess
import sys
from pathlib import Path
from xml.etree import ElementTree


def write_images(project, values):
    images=project/'_assist/images';images.mkdir(parents=True)
    size=0
    for name, value in values.items():
        if not re.fullmatch(r'[a-f0-9]{32}',name):raise ValueError('无效的图片标识。')
        data=base64.b64decode(value,validate=True);size+=len(data)
        if size>24*1024*1024 or len(data)>8*1024*1024 or not data.startswith(b'\x89PNG\r\n\x1a\n'):raise ValueError('Typst 图片过大或格式无效。')
        (images/name).write_bytes(data)


def compile_document(folder, body):
    project=folder/'project';project.mkdir(mode=0o700)
    write_images(project, body.get('images',{}))
    (project/'answer.typ').write_text(body['source'],encoding='utf-8')
    (project/'document.typ').write_text('#set page(width: 760pt, height: auto, margin: 18pt)\n#set text(font: ("Noto Sans CJK SC", "DejaVu Sans"), size: 12pt, lang: "zh")\n#include "answer.typ"\n',encoding='utf-8')
    result=subprocess.run(['typst','compile','--root',str(project),'--format','svg',
                           '--diagnostic-format','short',str(project/'document.typ'),str(folder/'page-{p}.svg')],
                          cwd=project,capture_output=True,timeout=30)
    logs=result.stderr.decode('utf-8',errors='replace').replace(str(project)+'/','')[:2000]
    if result.returncode:raise ValueError(logs or 'Typst 编译失败。')
    files=sorted(folder.glob('page-*.svg'),key=lambda p:int(p.stem.split('-')[-1]))
    if not 1<=len(files)<=12:raise ValueError('每格最多预览 12 页，请拆分单元格。')
    pages=[];size=0
    for file in files:
        size+=file.stat().st_size
        if size>16*1024*1024:raise ValueError('Typst 输出超过 16 MB，请简化内容。')
        svg=file.read_text(encoding='utf-8');root=ElementTree.fromstring(svg)
        box=[float(n) for n in root.attrib.get('viewBox','').split()]
        if len(box)!=4 or not 0<box[2]<=4000 or not 0<box[3]<=20000:raise ValueError('Typst 页面过大，请设置合理的 page 尺寸或拆分内容。')
        pages.append(svg)
    return {'pages':pages,'warnings':logs,'compiler':'typst 0.15.1'}


if __name__=='__main__':
    folder=Path(sys.argv[1])
    try:result=compile_document(folder,json.loads((folder/'request.json').read_text()))
    except subprocess.TimeoutExpired:result={'error':'Typst 编译超过 30 秒，请简化内容。'}
    except Exception as error:result={'error':str(error)[:2000]}
    (folder/'result.json').write_text(json.dumps(result,ensure_ascii=False),encoding='utf-8')
