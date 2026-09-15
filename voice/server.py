"""Single-profile GPT-SoVITS adapter with validated PCM cache; standard library + FFmpeg."""
import argparse,hashlib,io,json,os,subprocess,tempfile,threading,urllib.request,wave
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import unicodedata

def digest(path):
    h=hashlib.sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
    return h.hexdigest()

def canonical(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()
def normalize(text):return ' '.join(unicodedata.normalize('NFC',text).split())
def wav_seconds(data):
    with wave.open(io.BytesIO(data)) as w:
        n=w.getnframes();rate=w.getframerate()
        if (w.getnchannels(),w.getsampwidth(),rate)!=(1,2,32000) or n<4800 or len(w.readframes(n))!=n*2:raise ValueError('Invalid/truncated PCM audio')
    return n/rate

def load_profile(path):
    profile=json.loads(Path(path).read_text(encoding='utf-8-sig'))
    root=Path(profile['model_root']).expanduser().resolve()
    profile['model_root']=str(root)
    for key in ('gpt_weights','sovits_weights','reference'):
        if not (root/profile[key]).is_file():raise ValueError('Missing profile file: '+key)
    if not str(profile.get('prompt_text','')).strip():raise ValueError('prompt_text must match the reference audio')
    return profile

class Voice:
    def __init__(self,profile_path,endpoint,cache_dir,ffmpeg='ffmpeg'):
        self.profile=load_profile(profile_path);self.endpoint=endpoint.rstrip('/');self.ffmpeg=ffmpeg
        self.cache=Path(cache_dir);self.cache.mkdir(parents=True,exist_ok=True)
        self.lock=threading.Lock();self.opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        root=Path(self.profile['model_root'])
        identity={'schema':'portable-pcm32-v1','profile':self.profile,
                  'files':{k:digest(root/self.profile[k]) for k in ('gpt_weights','sovits_weights','reference')},
                  'engine':{str(p.relative_to(root)):digest(p) for p in [root/'api_v2.py',root/'GPT_SoVITS/TTS_infer_pack/TTS.py'] if p.is_file()},
                  'ffmpeg':subprocess.check_output([ffmpeg,'-version'],text=True).splitlines()[0]}
        self.fingerprint=hashlib.sha256(canonical(identity)).hexdigest()

    def status(self):
        ready=False
        try:
            with self.opener.open(self.endpoint+'/docs',timeout=2) as r:ready=r.status==200
        except OSError:pass
        return {'ready':ready,'profile':self.fingerprint,'name':str(self.profile.get('name','GPT-SoVITS'))[:80],'max_chars':500}

    def render(self,text):
        text=normalize(text)
        if not text or len(text)>500:raise ValueError('Expected 1-500 characters')
        key=hashlib.sha256(canonical({'profile':self.fingerprint,'text':text})).hexdigest()
        target=self.cache/(key+'.wav');meta=self.cache/(key+'.json')
        with self.lock:
            try:
                data=target.read_bytes();item=json.loads(meta.read_text())
                if hashlib.sha256(data).hexdigest()!=item['sha256']:raise ValueError('Cache hash mismatch')
                wav_seconds(data);return data,True
            except (OSError,ValueError,KeyError,wave.Error,EOFError):pass
            payload={**self.profile.get('inference',{}),'text':text,
                     'ref_audio_path':str(Path(self.profile['model_root'])/self.profile['reference']),
                     'prompt_text':self.profile['prompt_text'],'prompt_lang':self.profile['prompt_lang'],
                     'media_type':'wav','streaming_mode':False}
            request=urllib.request.Request(self.endpoint+'/tts',data=canonical(payload),headers={'Content-Type':'application/json'})
            with self.opener.open(request,timeout=300) as response:
                raw=response.read(16*1024*1024+1)
                if len(raw)>16*1024*1024:raise ValueError('TTS response exceeds 16 MB')
            with tempfile.TemporaryDirectory(dir=self.cache) as temp:
                source=Path(temp)/'input.wav';out=Path(temp)/'output.wav';source.write_bytes(raw)
                subprocess.run([self.ffmpeg,'-v','error','-y','-i',str(source),'-ac','1','-ar','32000','-c:a','pcm_s16le',str(out)],check=True,capture_output=True,timeout=60)
                data=out.read_bytes();wav_seconds(data);os.replace(out,target)
            part=meta.with_suffix('.part');part.write_bytes(canonical({'sha256':hashlib.sha256(data).hexdigest(),'seconds':wav_seconds(data),'profile':self.fingerprint}));os.replace(part,meta)
            return data,False

def make_server(voice,host,port):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args):pass
        def setup(self):super().setup();self.connection.settimeout(330)
        def send(self,status,data,mime='application/json',headers=None):
            self.send_response(status);self.send_header('Content-Type',mime);self.send_header('Content-Length',str(len(data)));self.send_header('Cache-Control','no-store');self.send_header('X-Content-Type-Options','nosniff')
            for k,v in (headers or {}).items():self.send_header(k,str(v))
            self.end_headers();self.wfile.write(data)
        def do_GET(self):
            if self.path!='/status':return self.send(404,b'{}')
            self.send(200,canonical(voice.status()))
        def do_POST(self):
            if self.path!='/render':return self.send(404,b'{}')
            if self.headers.get('Origin') or self.headers.get('X-Book-Assistant')!='1':return self.send(403,b'{}')
            try:
                length=int(self.headers.get('Content-Length','0'))
                if not 0<length<=8192:return self.send(413,b'{}')
                body=json.loads(self.rfile.read(length))
                if set(body)!= {'text','profile'} or not isinstance(body['text'],str):raise ValueError()
                if body['profile']!=voice.fingerprint:return self.send(409,b'{}')
                data,hit=voice.render(body['text'])
                self.send(200,data,'audio/wav',{'X-Voice-Profile':voice.fingerprint,'X-Audio-SHA256':hashlib.sha256(data).hexdigest(),'X-Voice-Cache':'hit' if hit else 'miss'})
            except (BrokenPipeError,ConnectionResetError):pass
            except Exception as e:
                # Avoid logging text, local paths, reference transcripts or upstream errors.
                print('Voice request failed: '+type(e).__name__,flush=True)
                self.send(503,canonical({'detail':'Voice unavailable; check engine and profile configuration'}))
    return ThreadingHTTPServer((host,port),Handler)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--profile',type=Path,required=True);p.add_argument('--endpoint',default='http://127.0.0.1:19886');p.add_argument('--host',default='127.0.0.1');p.add_argument('--port',type=int,default=19887);p.add_argument('--cache',type=Path,default=Path(__file__).parent/'cache');p.add_argument('--ffmpeg',default='ffmpeg');a=p.parse_args()
    server=make_server(Voice(a.profile,a.endpoint,a.cache,a.ffmpeg),a.host,a.port)
    print(f'Voice bridge: http://{a.host}:{a.port}',flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()
