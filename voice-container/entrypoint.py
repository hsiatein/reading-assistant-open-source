"""Supervise the loopback TTS engine and the fixed-profile reading/cache API."""
import hashlib,json,os,signal,subprocess,sys,time,urllib.request
from pathlib import Path

STATE=Path('/state');ROOT=Path('/gpt-sovits');BUNDLE=Path('/voice-container')
STATE.mkdir(parents=True,exist_ok=True)
children=[]
def stop(*_):
    for child in children:
        if child.poll() is None:child.terminate()
    for child in children:
        try:child.wait(timeout=10)
        except subprocess.TimeoutExpired:child.kill();child.wait()
signal.signal(signal.SIGTERM,lambda *_:(stop(),sys.exit(0)))
signal.signal(signal.SIGINT,lambda *_:(stop(),sys.exit(0)))

def main():
    result=subprocess.run([sys.executable,str(BUNDLE/'probe_gpu.py')],capture_output=True,text=True,timeout=120)
    if result.returncode:
        print(result.stdout,flush=True);print(result.stderr,file=sys.stderr,flush=True)
        raise RuntimeError('GPU validation failed; CPU fallback is disabled')
    gpu=json.loads(result.stdout.strip().splitlines()[-1]);print(json.dumps({'event':'gpu-ready',**gpu}),flush=True)
    os.environ['HIP_VISIBLE_DEVICES']=gpu['selected'].split(':')[1]
    profile=json.loads(Path('/config/profile.json').read_text(encoding='utf-8-sig'))
    profile['model_root']=str(ROOT)
    for key in ('gpt_weights','sovits_weights','reference'):
        if not (ROOT/profile[key]).is_file():raise ValueError('Missing profile file: '+key)
    if not profile.get('prompt_text','').strip():raise ValueError('Reference transcript is required')
    profile_path=STATE/'profile.json';profile_path.write_text(json.dumps(profile,ensure_ascii=False),encoding='utf-8')
    os.environ['READING_VOICE_PROFILE']=str(profile_path)
    os.environ['READING_VOICE_CACHE']='/cache'
    identity={k:gpu[k] for k in ('torch','hip')}
    identity.update(platform=os.getenv('VOICE_RUNTIME_PLATFORM', 'linux-wsl2'),requirements=hashlib.sha256((BUNDLE/'requirements.freeze.txt').read_bytes()).hexdigest())
    runtime=STATE/'runtime-identity.json';runtime.write_text(json.dumps(identity),encoding='utf-8')
    os.environ['READING_VOICE_RUNTIME']=str(runtime)
    custom={'device':'cuda:0','is_half':True,'version':profile['version'],
        't2s_weights_path':str(ROOT/profile['gpt_weights']), 'vits_weights_path':str(ROOT/profile['sovits_weights']),
        'bert_base_path':str(ROOT/'GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large'),
        'cnhuhbert_base_path':str(ROOT/'GPT_SoVITS/pretrained_models/chinese-hubert-base')}
    config=STATE/'tts-runtime.yaml';config.write_text(json.dumps({'custom':custom},ensure_ascii=False),encoding='utf-8')
    engine=subprocess.Popen([sys.executable,'-s','-u',str(BUNDLE/'engine.py'),'-c',str(config),'-a','127.0.0.1','-p','19886'],cwd=ROOT)
    children.append(engine)
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));deadline=time.monotonic()+600
    while time.monotonic()<deadline:
        if engine.poll() is not None:raise RuntimeError('TTS engine exited during startup')
        try:
            with opener.open('http://127.0.0.1:19886/docs',timeout=2) as response:
                if response.status==200:break
        except OSError:pass
        time.sleep(1)
    else:raise TimeoutError('TTS startup exceeded 600 seconds')
    performance=json.loads((STATE/'optimization.json').read_text(encoding='utf-8'))
    identity['optimization']=performance['identity']
    runtime.write_text(json.dumps(identity),encoding='utf-8')
    bridge=subprocess.Popen([sys.executable,'-s','-u','/voice/reading_service.py','--host',os.getenv('VOICE_HTTP_HOST','0.0.0.0'),'--port',os.getenv('VOICE_HTTP_PORT','8080'),'--endpoint','http://127.0.0.1:19886'],cwd='/voice')
    children.append(bridge)
    while True:
        if any(child.poll() is not None for child in children):raise RuntimeError('A voice service exited')
        time.sleep(1)

try:main()
finally:stop()
