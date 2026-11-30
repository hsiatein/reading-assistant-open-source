"""Launch upstream API with optional, fixed-profile acceleration and startup warmup."""
import hashlib,json,os,runpy,sys,time,traceback
from pathlib import Path
import torch

ROOT=Path('/gpt-sovits')
HERE=Path(__file__).resolve().parent
sys.path[:0]=[str(HERE),str(ROOT),str(ROOT/'GPT_SoVITS')]


def optimize(tts,profile):
    started=time.perf_counter();features={};warnings=[]
    enabled=os.getenv('VOICE_FAST','1')!='0'
    if enabled:
        from fast_inference import install_basic,install_bert_features
        import conditioning,g2pw_dedup
        from semantic_graph import SemanticGraph
        features.update(install_basic(tts))
        features['bert_features_only']=install_bert_features(tts)
        features['reference_conditioning']=conditioning.install(tts)
        try:
            features['g2pw']=g2pw_dedup.install(ROOT/'GPT_SoVITS/text/G2PWModel/g2pW.onnx',
                Path('/state/optimized-models'),threads=int(os.getenv('VOICE_G2PW_THREADS','4')))
        except Exception as exc:
            warnings.append('G2PW acceleration unavailable: '+type(exc).__name__+': '+str(exc))
            traceback.print_exc()
        try:
            sampling={k:profile['inference'][k] for k in ['top_k','top_p','temperature','repetition_penalty']}
            graph=SemanticGraph(tts.t2s_model.model,sampling,capacity=4096,compile_step=True,attention='triton',pipeline=True)
            tts.t2s_model.model.infer_panel_batch_infer=graph.infer
            tts._reading_semantic_graph=graph
            features['semantic_graph']={'capacity':4096,'compiled':True,'attention':'triton-128','pipeline':True}
        except Exception as exc:
            warnings.append('Semantic acceleration unavailable: '+type(exc).__name__+': '+str(exc))
            traceback.print_exc()
    compile_seconds=time.perf_counter()-started
    payload={**profile['inference'],'ref_audio_path':str(ROOT/profile['reference']),
       'prompt_text':profile['prompt_text'],'prompt_lang':profile['prompt_lang']}
    for text in ['阅读助手已经准备好了。','理解一个概念，可以先想一想它要解决的问题。再把定义、公式和具体例子联系起来。']:
        results=list(tts.run({**payload,'text':text}))
        assert results and all(rate==32000 and len(audio)>4800 for rate,audio in results), 'Voice startup warmup failed'
    torch.cuda.synchronize()
    sources={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in [HERE/n for n in
       ['engine.py','fast_inference.py','semantic_graph.py','semantic_kernels.py','conditioning.py','g2pw_dedup.py']]}
    for name in ['GPT_SoVITS/AR/models/t2s_model.py','GPT_SoVITS/AR/models/utils.py']:
        sources[name]=hashlib.sha256((ROOT/name).read_bytes()).hexdigest()
    identity={'schema':1,'enabled':enabled,'features':features,'sources':sources}
    return {'identity':identity,'compile_setup_seconds':compile_seconds,'optimization_and_warmup_seconds':time.perf_counter()-started,
        'peak_allocated':torch.cuda.max_memory_allocated(),'peak_reserved':torch.cuda.max_memory_reserved(),'warnings':warnings}


def main():
    from GPT_SoVITS.TTS_infer_pack.TTS import TTS
    original=TTS.__init__
    profile=json.loads(Path(os.environ['READING_VOICE_PROFILE']).read_text(encoding='utf-8'))
    def initialize(self,*args,**kwargs):
        original(self,*args,**kwargs)
        result=optimize(self,profile)
        target=Path('/state/optimization.json');temporary=target.with_suffix('.part')
        temporary.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8');os.replace(temporary,target)
        print(json.dumps({'event':'voice-warm-ready',**result},ensure_ascii=False),flush=True)
    TTS.__init__=initialize
    sys.argv[0]=str(ROOT/'api_v2.py')
    runpy.run_path(sys.argv[0],run_name='__main__')


if __name__=='__main__':main()
