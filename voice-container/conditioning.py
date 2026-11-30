"""Memoize fixed reference conditioning; never memoize generated text/audio.

The synthesis equations follow GPT-SoVITS module/models.py, MIT licensed.
Copyright (c) 2024 RVC-Boss. See GPT-SOVITS-LICENSE.txt.
"""
import torch
from torch.nn import functional as F


class TensorMemo:
    def __init__(self,maximum=4):self.items=[];self.maximum=maximum
    def get(self,tensors,compute):
        signature=tuple(t._version for t in tensors)
        for previous,versions,result in self.items:
            if versions==signature and len(previous)==len(tensors) and all(a is b for a,b in zip(previous,tensors)):
                return result
        result=compute()
        if len(self.items)>=self.maximum:self.items.pop(0)
        self.items.append((tuple(tensors),signature,result))
        return result


def install(tts):
    m=tts.vits_model
    if not getattr(m,'is_v2pro',False):return False
    original=m.decode;memo=TensorMemo()
    @torch.no_grad()
    def decode(codes,text,refer,noise_scale=.5,speed=1,sv_emb=None):
        refs=refer if type(refer)==list else [refer]
        speakers=sv_emb if type(refer)==list else [sv_emb]
        if any(r is None for r in refs) or speakers is None or any(s is None for s in speakers):
            return original(codes,text,refer,noise_scale,speed,sv_emb)
        def conditioning():
            vectors=[]
            for ref,speaker in zip(refs,speakers):
                mask=torch.ones((1,1,ref.shape[2]),device=ref.device,dtype=ref.dtype)
                ge=m.ref_enc(ref[:,:704]*mask,mask)
                ge+=m.sv_emb(speaker).unsqueeze(-1)
                vectors.append(m.prelu(ge))
            ge=torch.stack(vectors,0).mean(0) if type(refer)==list else vectors[0]
            return ge,m.ge_to512(ge.transpose(2,1)).transpose(2,1)
        ge,ge512=memo.get([*refs,*speakers],conditioning)
        lengths=torch.tensor([codes.shape[2]*2],device=codes.device)
        text_lengths=torch.tensor([text.shape[-1]],device=text.device)
        quantized=m.quantizer.decode(codes)
        if m.semantic_frame_rate=='25hz':
            quantized=F.interpolate(quantized,size=int(quantized.shape[-1]*2),mode='nearest')
        _,mean,logs,mask,_,_=m.enc_p(quantized,lengths,text,text_lengths,ge512,speed)
        z=mean+torch.randn_like(mean)*torch.exp(logs)*noise_scale
        z=m.flow(z,mask,g=ge,reverse=True)
        return m.dec(z*mask,g=ge)
    m.decode=decode
    for name,module in m.named_modules():
        if name.endswith(('.cond','.cond_layer')) and isinstance(module,torch.nn.Conv1d):
            old=module.forward;cache=TensorMemo()
            def forward(x,_old=old,_cache=cache):return _cache.get([x],lambda:_old(x))
            module.forward=forward
    return True
