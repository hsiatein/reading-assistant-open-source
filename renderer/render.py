"""Render submitted HTML offline; no model, book data, host files or credentials."""
import asyncio,base64,json,subprocess,sys
from pathlib import Path
from playwright.async_api import async_playwright
folder=Path(sys.argv[1]);body=json.loads((folder/'request.json').read_text());errors=[]
def ffmpeg(args):
    p=subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-nostdin','-y',*args],capture_output=True,timeout=120)
    if p.returncode:raise ValueError('视频编码失败：'+p.stderr.decode(errors='replace')[-800:])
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
        page=await context.new_page();page.set_default_timeout(12000);page.on('pageerror',lambda e:errors.append(str(e)[:500]) if len(errors)<12 else None)
        async def route(r):
            from urllib.parse import urlsplit
            u=urlsplit(r.request.url)
            if u.netloc=='visual.local' and u.path=='/':await r.fulfill(status=200,content_type='text/html',body=body['html']);return
            if u.netloc=='visual.local' and u.path.startswith('/_assist/visual-libs/'):
                name=u.path.removeprefix('/_assist/visual-libs/');f=(Path('/renderer/vendor')/name).resolve()
                if f.is_relative_to('/renderer/vendor') and f.is_file():await r.fulfill(status=200,headers={'Access-Control-Allow-Origin':'*'},content_type='text/javascript',body=f.read_bytes());return
            await r.abort()
        await context.route('**/*',route)
        await page.goto('http://visual.local/',wait_until='load');await page.evaluate('document.fonts.ready');await page.wait_for_timeout(400)
        if body['format']=='video':
            if not await page.evaluate('typeof window.renderFrame === "function"'):raise ValueError('视频场景需要定义 window.renderFrame(t)，t 的单位是秒。')
            fps=15;frames=round(body['seconds']*fps)
            for i in range(frames):
                await page.evaluate('async t=>{await window.renderFrame(t);await new Promise(requestAnimationFrame)}',i/fps)
                await page.screenshot(path=str(folder/f'frame-{i:04d}.png'),animations='allow')
                if errors:raise ValueError('场景脚本错误：'+'; '.join(errors))
            ffmpeg(['-framerate',str(fps),'-i',str(folder/'frame-%04d.png'),'-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2','-c:v','libx264','-preset','fast','-crf','20','-pix_fmt','yuv420p','-movflags','+faststart',str(folder/'result.mp4')])
        else:
            if await page.evaluate('typeof window.renderFrame === "function"'):await page.evaluate('window.renderFrame(0)')
            await page.screenshot(path=str(folder/'result.png'))
        await browser.close()
        if errors:raise ValueError('场景脚本错误：'+'; '.join(errors))
        return {'mime':'video/mp4' if body['format']=='video' else 'image/png','width':body['width'],'height':body['height'],'duration':body['seconds'] if body['format']=='video' else None,'logs':errors}
try:result=asyncio.run(run())
except Exception as e:result={'error':str(e)[:2000]}
(folder/'result.json').write_text(json.dumps(result,ensure_ascii=False))
