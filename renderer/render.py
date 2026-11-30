"""Render submitted HTML offline; no model, book data, host files or credentials."""
import asyncio,base64,json,subprocess,sys,time
from pathlib import Path
from PIL import Image
from playwright.async_api import async_playwright
folder=Path(sys.argv[1]);body=json.loads((folder/'request.json').read_text());errors=[]
def ffmpeg(args):
    p=subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-nostdin','-y','-filter_threads','2','-filter_complex_threads','2',*args[:-1],'-threads','2',args[-1]],capture_output=True,timeout=120)
    if p.returncode:
        detail=p.stderr.decode(errors='replace');raise ValueError('视频编码失败：'+detail[:600]+(' … '+detail[-700:] if len(detail)>600 else ''))
def visible(path):
    with Image.open(path) as im:return any(lo!=hi for lo,hi in im.convert('RGB').getextrema())
async def run():
    if body['format']=='import-video':
        data=base64.b64decode(body['data'],validate=True)
        if len(data)>32*1024*1024:raise ValueError('视频超过 32 MB。')
        source=folder/'input.media';source.write_bytes(data)
        probe=subprocess.run(['ffprobe','-v','error','-protocol_whitelist','file,pipe','-show_format','-show_streams','-of','json',str(source)],capture_output=True,timeout=12)
        info=json.loads(probe.stdout);fmt=info.get('format',{});duration=float(fmt.get('duration',0))
        if not any(x in fmt.get('format_name','') for x in ['mov,mp4','matroska,webm']) or not 0<duration<=120:raise ValueError('请使用 120 秒以内的 MP4 或 WebM。')
        ffmpeg(['-protocol_whitelist','file,pipe','-i',str(source),'-t','120','-vf','scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2','-r','24','-c:v','libx264','-preset','fast','-crf','23','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',str(folder/'result.mp4')])
        return {'mime':'video/mp4','duration':duration,'logs':[]}
    async with async_playwright() as p:
        browser=await p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-angle=swiftshader','--disable-background-networking'])
        context=await browser.new_context(viewport={'width':body['width'],'height':body['height']},device_scale_factor=1,service_workers='block',accept_downloads=False)
        page=await context.new_page();page.set_default_timeout(12000)
        def error(message):
            message=str(message)[:1000]
            if len(errors)<20 and message not in errors:errors.append(message)
        page.on('pageerror',lambda e:error(e))
        page.on('console',lambda msg:error('console.error: '+msg.text) if msg.type=='error' else None)
        page.on('requestfailed',lambda req:error('资源请求失败：'+req.url[:350]+' '+str(req.failure)))
        async def dialog(value):
            error('作品试图打开浏览器对话框：'+value.type);await value.dismiss()
        page.on('dialog',dialog)
        async def route(r):
            from urllib.parse import urlsplit
            u=urlsplit(r.request.url)
            if u.netloc=='visual.local' and u.path=='/':
                await r.fulfill(status=200,content_type='text/html',body='<style>html,body{margin:0;overflow:hidden}iframe{width:100vw;height:100vh;border:0;display:block}</style><iframe sandbox="allow-scripts" src="/content"></iframe>');return
            if u.netloc=='visual.local' and u.path=='/content':await r.fulfill(status=200,content_type='text/html',body=body['html']);return
            if u.netloc=='visual.local' and u.path=='/favicon.ico':await r.fulfill(status=204,body='');return
            if u.netloc=='visual.local' and u.path.startswith('/_assist/visual-libs/'):
                name=u.path.removeprefix('/_assist/visual-libs/');f=(Path('/renderer/vendor')/name).resolve()
                if f.is_relative_to('/renderer/vendor') and f.is_file():await r.fulfill(status=200,headers={'Access-Control-Allow-Origin':'*'},content_type='text/javascript',body=f.read_bytes());return
            error('作品请求了不可用资源：'+r.request.url[:500]);await r.abort()
        await context.route('**/*',route)
        await page.goto('http://visual.local/',wait_until='load')
        frame=await (await page.query_selector('iframe')).content_frame()
        await frame.evaluate('document.fonts.ready')
        started=time.monotonic();explicit=False
        while True:
            if errors:raise ValueError('场景校验失败：'+'; '.join(errors))
            state=await frame.evaluate('window.BookVisual?.status || null')
            if state and state.get('errors'):raise ValueError('场景校验失败：'+'; '.join(state['errors']))
            explicit=bool(state and state.get('ready'))
            if explicit or not body.get('require_ready',False):break
            if time.monotonic()-started>12:raise ValueError('作品未在 12 秒内发出就绪信号。完成异步初始化和首帧绘制后调用 window.BookVisual.ready()；源码已保留，尚未发布。')
            await page.wait_for_timeout(100)
        # Observe startup after the author's readiness signal, not merely after HTML load.
        for _ in range(30):
            await page.wait_for_timeout(100)
            if errors:raise ValueError('场景校验失败：'+'; '.join(errors))
            state=await frame.evaluate('window.BookVisual?.status || null')
            if state and state.get('errors'):raise ValueError('场景校验失败：'+'; '.join(state['errors']))
        warnings=(state or {}).get('warnings',[])
        overflow=await frame.evaluate('({x:document.documentElement.scrollWidth>innerWidth+2,y:document.documentElement.scrollHeight>innerHeight+2})')
        if overflow['x'] or overflow['y']:warnings.append('内容超出输出视口，截图可能裁切。请核对布局与预览。')
        if body['format']=='video':
            if not await frame.evaluate('typeof window.renderFrame === "function"'):raise ValueError('视频场景需要定义 window.renderFrame(t)，t 的单位是秒。')
            fps=15;frames=round(body['seconds']*fps);any_visible=False
            for i in range(frames):
                await frame.evaluate('async t=>{await window.renderFrame(t);await new Promise(requestAnimationFrame)}',i/fps)
                await page.screenshot(path=str(folder/f'frame-{i:04d}.png'),animations='allow')
                if not any_visible:any_visible=visible(folder/f'frame-{i:04d}.png')
                if errors:raise ValueError('场景脚本错误：'+'; '.join(errors))
            if not any_visible:raise ValueError('视频所有帧均为单一颜色，未确认可见内容；尚未发布。')
            await browser.close()
            ffmpeg(['-framerate',str(fps),'-i',str(folder/'frame-%04d.png'),'-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2','-c:v','libx264','-preset','fast','-crf','20','-pix_fmt','yuv420p','-movflags','+faststart',str(folder/'result.mp4')])
        else:
            if await frame.evaluate('typeof window.renderFrame === "function"'):await frame.evaluate('window.renderFrame(0)')
            await page.screenshot(path=str(folder/'result.png'))
            if not visible(folder/'result.png'):raise ValueError('预览只有单一颜色，未确认可见内容；尚未发布。')
        if body['format']!='video':await browser.close()
        if errors:raise ValueError('场景脚本错误：'+'; '.join(errors))
        return {'mime':'video/mp4' if body['format']=='video' else 'image/png','width':body['width'],'height':body['height'],'duration':body['seconds'] if body['format']=='video' else None,'logs':errors,
                'validation':{'version':1,'environment':'sandbox-opaque','readiness':'explicit' if explicit else 'not_signalled','static_preview':'passed','interaction':'not_tested','observed_ms':3000,'warnings':warnings}}
try:result=asyncio.run(run())
except Exception as e:result={'error':str(e)[:2000]}
(folder/'result.json').write_text(json.dumps(result,ensure_ascii=False))
