"""Contract regression via the existing renderer API; never writes reader data."""
import argparse,asyncio,base64,io,json,os,sys,time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from PIL import Image
from app.artifacts import Renderer,compile_html
from app.math_board import graph_html
from app.visual_contract import validation_ok

async def verify(output):
    renderer=Renderer();health=await renderer.request('/healthz')
    assert health.get('visual_contract')==1,health
    canvas='<canvas width="640" height="360"></canvas>'
    draw="const c=document.querySelector('canvas').getContext('2d');c.fillStyle='blue';c.fillRect(0,0,320,180);"
    cases=[
      ('canvas',canvas+'<script>'+draw+'BookVisual.ready()</script>',True,'image'),
      ('late_drawing',canvas+'<script>setTimeout(()=>{'+draw+'BookVisual.ready()},2500)</script>',True,'image'),
      ('three','<script type="module">import * as THREE from "three";const r=new THREE.WebGLRenderer();r.setSize(640,360);document.body.append(r.domElement);const scene=new THREE.Scene();const c=new THREE.PerspectiveCamera(50,640/360,.1,100);c.position.z=4;scene.add(new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshNormalMaterial()));r.render(scene,c);BookVisual.ready();</script>',True,'interactive'),
      ('video',canvas+'<script>const c=document.querySelector("canvas").getContext("2d");window.renderFrame=t=>{c.fillStyle="white";c.fillRect(0,0,640,360);c.fillStyle="blue";c.fillRect(50+t*100,50,100,100)};renderFrame(0);BookVisual.ready();</script>',True,'video'),
      ('external_script','<script src="https://example.invalid/no.js"></script><p>Content</p><script>BookVisual.ready()</script>',False,'image'),
      ('caught_error',canvas+'<script>try{throw Error("caught-render-error")}catch(e){console.error(e)}BookVisual.ready()</script>',False,'image'),
      ('late_error',canvas+'<script>'+draw+'BookVisual.ready();setTimeout(()=>{throw Error("late-render-error")},2500)</script>',False,'image'),
      ('storage',canvas+'<script>localStorage.setItem("test","x");'+draw+'BookVisual.ready()</script>',False,'image'),
      ('no_ready','<p>Visible but not initialized</p>',False,'image'),
      ('blank','<script>BookVisual.ready()</script>',False,'image'),
      ('blank_video','<script>window.renderFrame=()=>{};BookVisual.ready()</script>',False,'video'),
      ('jsxgraph',graph_html("board.create('point',[1,2],{id:'A'});",'http://visual.local','a'*32),True,'graph'),
      ('jsxgraph_error',graph_html('throw Error("graph failed")','http://visual.local','a'*32),False,'graph'),
    ]
    rows=[]
    for name,source,expected,kind in cases:
        start=time.monotonic();row={'name':name,'expected_success':expected}
        try:
            value=await renderer.request('/render',{'html':source if kind=='graph' else compile_html(source,strict=True),'format':'interactive' if kind=='graph' else kind,'width':640,'height':360,'seconds':1,'require_ready':True})
            row.update(success=True,validation=value.get('validation'),bytes=len(base64.b64decode(value['data'])))
            if value['mime']=='image/png':
                with Image.open(io.BytesIO(base64.b64decode(value['data']))) as im:row['colors']=len(im.convert('RGB').getcolors(im.width*im.height) or [])
            row['passed']=expected and validation_ok(value.get('validation')) and (row.get('colors',2)>1)
        except Exception as error:row.update(success=False,error=str(error),passed=not expected)
        row['seconds']=round(time.monotonic()-start,2);rows.append(row);print(json.dumps(row,ensure_ascii=False),flush=True)
    Path(output).write_text(json.dumps({'health':health,'cases':rows,'passed':all(x['passed'] for x in rows)},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    if not all(x['passed'] for x in rows):raise SystemExit('Visual contract verification failed')

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--output',default='reports/visual-delivery-verification.json');args=p.parse_args();asyncio.run(verify(args.output))
