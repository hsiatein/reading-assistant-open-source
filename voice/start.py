"""Start a configured api_v2.py and the cache bridge, without a WebUI. Ctrl+C stops both."""
import argparse,json,os,socket,subprocess,sys,time,urllib.request
from pathlib import Path
try:from .server import load_profile,Voice,make_server
except ImportError:from server import load_profile,Voice,make_server

def engine_config(profile):
    root=Path(profile['model_root'])
    custom={k:profile[k] for k in ('version','device','is_half')}
    for dest,src in [('t2s_weights_path','gpt_weights'),('vits_weights_path','sovits_weights'),('bert_base_path','bert_base_path'),('cnhuhbert_base_path','cnhuhbert_base_path')]:
        target=root/profile[src]
        if not target.exists():raise ValueError('Missing model component: '+src)
        custom[dest]=str(target)
    return {'custom':custom}

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--profile',type=Path,default=Path(__file__).parent/'profile.json');p.add_argument('--python',default=sys.executable);p.add_argument('--host',default='127.0.0.1');p.add_argument('--port',type=int,default=19887);p.add_argument('--engine-port',type=int,default=19886);p.add_argument('--ffmpeg',default='ffmpeg');a=p.parse_args()
    profile=load_profile(a.profile);root=Path(profile['model_root']);runtime=Path(__file__).parent/'.runtime';runtime.mkdir(exist_ok=True)
    for host,port in [('127.0.0.1',a.engine_port),(a.host,a.port)]:
        with socket.socket() as probe:probe.bind((host,port))
    config=runtime/'tts-runtime.json';config.write_text(json.dumps(engine_config(profile),ensure_ascii=False),encoding='utf-8')
    env=os.environ.copy();env.update(PYTHONUTF8='1',PYTHONNOUSERSITE='1',PYTHONDONTWRITEBYTECODE='1')
    env['PYTHONPATH']=os.pathsep.join(str(root/sub) for sub in ['.','GPT_SoVITS','GPT_SoVITS/BigVGAN','tools'])
    endpoint=f'http://127.0.0.1:{a.engine_port}';opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));server=None
    with (runtime/'engine.log').open('w',encoding='utf-8') as log:
        process=subprocess.Popen([a.python,'-s','-u',str(root/'api_v2.py'),'-c',str(config.resolve()),'-a','127.0.0.1','-p',str(a.engine_port)],cwd=root,env=env,stdout=log,stderr=log,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
        try:
            deadline=time.monotonic()+240
            while True:
                if process.poll() is not None:raise RuntimeError('Engine exited; inspect voice/.runtime/engine.log locally')
                try:
                    with opener.open(endpoint+'/docs',timeout=2) as response:
                        if response.status==200:break
                except OSError:pass
                if time.monotonic()>deadline:raise TimeoutError('Engine startup timed out')
                time.sleep(1)
            voice=Voice(a.profile,endpoint,Path(__file__).parent/'cache',a.ffmpeg);server=make_server(voice,a.host,a.port)
            print(f'Voice bridge ready: http://{a.host}:{a.port}\nSet ASSIST_SPEECH_URL to this bridge address as reachable from the assistant container.\nCtrl+C stops both processes.',flush=True)
            server.serve_forever()
        except KeyboardInterrupt:pass
        finally:
            if server:server.server_close()
            process.terminate()
            try:process.wait(timeout=10)
            except subprocess.TimeoutExpired:process.kill();process.wait()
