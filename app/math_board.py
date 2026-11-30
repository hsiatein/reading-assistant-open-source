"""Browser-only JSXGraph documents. The server validates/stores text, never runs it."""
import html
import json
import math
from pathlib import Path
from fastapi import HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

INSTRUCTIONS = '''kind=jsxgraph 表示数学画板，text/source 是 JSON 字符串：
{"version":1,"code":"board.create('functiongraph', [x => Math.sin(x)]);","state":{}}。
运行环境预置 JSXGraph 1.13.3 的 JXG 和二维 board，不要重新 initBoard、引入 CDN、fetch 或访问父页面。
使用 JavaScript 函数而非需要 eval 的字符串表达式。可用 board.create 创建 point、slider、functiongraph、circle、polygon、curve 等。
可拖动点和滑块应指定稳定且唯一的 id，以便保存位置。state.bbox 是 [左,上,右,下]，state.points 将点 id 映射到 [x,y]，state.sliders 将滑块 id 映射到数值。
修改代码时保留相容的 state，改变对象含义时清空相应状态。数学画板不需要本机计算服务，用户点击运行后才在隔离浏览器中执行。
不要声称已经运行或看过图像，除非实际取得渲染工具结果。'''

def parse_graph(text):
    if len(text)>60000:raise ValueError('数学画板最多 60000 字符。')
    if not text.strip():return {'version':1,'code':'','state':{}}
    try:value=json.loads(text)
    except ValueError:value={'version':1,'code':text,'state':{}}
    if not isinstance(value,dict) or set(value)-{'version','code','state'} or value.get('version')!=1 or not isinstance(value.get('code'),str):
        raise ValueError('数学画板须包含 version: 1、code 和 state，或直接填写 JavaScript 源码。')
    state=value.get('state',{})
    if not isinstance(state,dict) or set(state)-{'bbox','points','sliders'}:raise ValueError('无效画板状态。')
    def number(n):return type(n) in (float,int) and math.isfinite(n) and abs(n)<=1e12
    if 'bbox' in state:
        b=state['bbox']
        if not isinstance(b,list) or len(b)!=4 or not all(number(n) for n in b) or b[0]>=b[2] or b[1]<=b[3]:raise ValueError('无效画板视野。')
    for name in ('points','sliders'):
        values=state.get(name,{})
        if not isinstance(values,dict) or len(values)>128:raise ValueError('画板最多保存 128 个点或滑块。')
        for key,v in values.items():
            if not key or len(key)>128 or key in ('__proto__','constructor','prototype'):raise ValueError('无效画板对象 ID。')
            if name=='points':
                if not isinstance(v,list) or len(v)!=2 or not all(number(n) for n in v):raise ValueError('无效点坐标。')
            elif not number(v):raise ValueError('无效滑块数值。')
    return {'version':1,'code':value['code'],'state':state}

def script_json(value):return json.dumps(value,ensure_ascii=False).replace('<','\\u003c').replace('\u2028','\\u2028').replace('\u2029','\\u2029')

def graph_html(text,origin,token):
    from .artifacts import compile_html
    graph=parse_graph(text)
    # Keep the code in a separate script: syntax errors are caught by the frame's error listener.
    # Escaping the HTML closing tag preserves JS strings while preventing a script-tag breakout.
    code=graph['code'].replace('</','<\\/')
    boot=(Path(__file__).parent/'math-board-frame.js').read_text(encoding='utf-8')
    source='<style>html,body{height:100%;overflow:hidden;background:#fff;color:#243240}#graph{width:100%;height:100%;touch-action:none}.JXGtext{font-family:system-ui!important}.JXG_navigation{position:absolute;bottom:4px;right:8px;background:#fff;padding:4px;border-radius:6px;cursor:pointer}</style><div id="graph" aria-label="交互数学画板"></div>'
    source+='<script>window.__graphConfig='+script_json({'state':graph['state'],'origin':origin,'token':token})+';'+boot+'</script>'
    source+='<script>window.__graphReady.then(function(board){try{(function(board,JXG){\n'+code+'\n})(board,JXG);window.__graphFinish();}catch(e){window.__graphError(e.message);}});</script>'
    return compile_html(source,origin,token=token)

class Preview(BaseModel):
    model_config=ConfigDict(extra='forbid')
    text:str=Field(max_length=60000)
    token:str=Field(pattern='^[a-f0-9]{32}$')

def install_math_board(app,protect):
    @app.post('/_assist/math-board/preview')
    async def preview(body:Preview,request:Request):
        protect(request)
        try:return {'html':graph_html(body.text,str(request.base_url).rstrip('/'),body.token)}
        except ValueError as error:raise HTTPException(400,str(error))
