"""Fixed-storage single-sequence semantic decoder with ROCm GPU graph replay."""
import torch
from types import SimpleNamespace
from torch.nn import functional as F


class GraphTransformer:
    def __init__(self, original, capacity=2048, capture=True, attention='sdpa'):
        self.original=original
        fields=['num_heads','hidden_dim','qkv_w','qkv_b','out_w','out_b','norm_w1','norm_b1','norm_eps1','norm_w2','norm_b2','norm_eps2']
        self.blocks=[SimpleNamespace(**{k:getattr(b,k) for k in fields},
           mlp=SimpleNamespace(**{k:getattr(b.mlp,k) for k in ['w1','b1','w2','b2']})) for b in original.blocks]
        b=self.blocks[0]
        self.capacity=capacity
        self.heads=b.num_heads
        self.dim=b.hidden_dim
        self.head_dim=self.dim//self.heads
        device,dtype=b.qkv_w.device,b.qkv_w.dtype
        self.input=torch.zeros((1,1,self.dim),device=device,dtype=dtype)
        self.position=torch.zeros(1,device=device,dtype=torch.int64)
        self.indices=torch.arange(capacity,device=device)
        self.keys=[torch.zeros((1,self.heads,capacity,self.head_dim),device=device,dtype=dtype) for _ in self.blocks]
        self.values=[torch.zeros_like(k) for k in self.keys]
        self.sequence_length=0
        self.active=False
        self.attention=attention
        if attention=='triton':
            from semantic_kernels import split_attention
            self.split_attention=split_attention
        if not capture:return
        stream=torch.cuda.Stream();stream.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(stream),torch.no_grad():
            for _ in range(3):self.step()
        torch.cuda.current_stream().wait_stream(stream)
        self.graph=torch.cuda.CUDAGraph()
        with torch.no_grad(),torch.cuda.graph(self.graph,stream=stream):
            self.output=self.step()
        torch.cuda.current_stream().wait_stream(stream)

    def step(self):
        x=self.input
        mask=(self.indices<=self.position).view(1,1,1,-1)
        for block,keys,values in zip(self.blocks,self.keys,self.values):
            q,k,v=F.linear(x,block.qkv_w,block.qkv_b).chunk(3,dim=-1)
            q=q.view(1,1,self.heads,self.head_dim).transpose(1,2)
            k=k.view(1,1,self.heads,self.head_dim).transpose(1,2)
            v=v.view(1,1,self.heads,self.head_dim).transpose(1,2)
            keys.index_copy_(2,self.position,k)
            values.index_copy_(2,self.position,v)
            attention=(self.split_attention(q,keys,values,self.position) if self.attention=='triton'
                       else F.scaled_dot_product_attention(q,keys,values,mask))
            attention=attention.transpose(1,2).reshape(1,1,self.dim)
            x=x+F.linear(attention,block.out_w,block.out_b)
            x=F.layer_norm(x,[self.dim],block.norm_w1,block.norm_b1,block.norm_eps1)
            x=x+F.linear(F.relu(F.linear(x,block.mlp.w1,block.mlp.b1)),block.mlp.w2,block.mlp.b2)
            x=F.layer_norm(x,[self.dim],block.norm_w2,block.norm_b2,block.norm_eps2)
        return x

    def process_prompt(self,x,attn_mask,padding_mask=None,torch_sdpa=True):
        result,k,v=self.original.process_prompt(x,attn_mask,padding_mask,torch_sdpa)
        self.sequence_length=x.shape[1]
        self.active=x.shape[0]==1 and self.sequence_length+1500<=self.capacity and torch_sdpa
        if self.active:
            for dest,source in zip(self.keys,k):
                dest[:,:,:self.sequence_length].copy_(source.view(1,self.sequence_length,self.heads,self.head_dim).transpose(1,2))
            for dest,source in zip(self.values,v):
                dest[:,:,:self.sequence_length].copy_(source.view(1,self.sequence_length,self.heads,self.head_dim).transpose(1,2))
        return result,k,v

    def decode_next_token(self,x,k,v,attn_mask=None,torch_sdpa=True):
        if not self.active:return self.original.decode_next_token(x,k,v,attn_mask,torch_sdpa)
        self.input.copy_(x)
        self.position.fill_(self.sequence_length)
        self.graph.replay()
        self.sequence_length+=1
        return self.output,k,v


class SemanticGraph(GraphTransformer):
    """Capture transformer, sampling, stop detection and next-input preparation."""
    def __init__(self, model, sampling, capacity=2048, compile_step=False, attention='sdpa', pipeline=False):
        from AR.models.utils import sample
        super().__init__(model.t2s_transformer,capacity,capture=False,attention=attention)
        self.model=model
        self.sampling=sampling
        self.pipeline=pipeline
        self.sample=sample
        self.fallback=model.infer_panel_batch_infer
        self.history=torch.zeros((1,capacity),device=self.input.device,dtype=torch.long)
        self.history_position=torch.ones(1,device=self.input.device,dtype=torch.long)
        model.ar_audio_position.extend_pe(self.input)
        self.decode_step=self.step
        if compile_step:
            # Keep stochastic sampling in its original torch implementation so
            # compiler RNG substitutions do not change the seeded voice.
            self.decode_step=torch.compile(self.step,fullgraph=True,dynamic=False,options={'triton.cudagraphs':False})
        step=self.full_step
        stream=torch.cuda.Stream();stream.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(stream),torch.no_grad():
            for _ in range(3):step()
        torch.cuda.current_stream().wait_stream(stream)
        self.host_flags=[torch.empty((),dtype=torch.bool,pin_memory=True) for _ in range(2)]
        self.copy_events=[torch.cuda.Event(blocking=True) for _ in range(2)]
        self.graph=torch.cuda.CUDAGraph()
        with torch.no_grad(),torch.cuda.graph(self.graph,stream=stream):
            self.stopped=step()
        torch.cuda.current_stream().wait_stream(stream)

    def full_step(self):
        x=self.decode_step()
        logits=self.model.ar_predict_layer(x[:,0])
        token=self.sample(logits,self.history,**self.sampling)[0].long()
        stopped=(token[0,0]==self.model.EOS)|(logits.argmax(-1)[0]==self.model.EOS)
        self.history.index_copy_(1,self.history_position,token)
        pe=self.model.ar_audio_position.pe.index_select(1,self.history_position)
        embedding=self.model.ar_audio_embedding(token)
        self.input.copy_(embedding*self.model.ar_audio_position.x_scale+self.model.ar_audio_position.alpha*pe)
        self.position.add_(1)
        self.history_position.add_(1)
        return stopped

    @torch.no_grad()
    def infer(self,x,x_lens,prompts,bert_feature,top_k=-100,top_p=100,early_stop_num=-1,
              temperature=1.0,repetition_penalty=1.35,**kwargs):
        options=dict(top_k=top_k,top_p=top_p,temperature=temperature,repetition_penalty=repetition_penalty)
        max_len=kwargs.get('max_len',x[0].shape[0])
        if (prompts is None or len(x)!=1 or prompts.shape[0]!=1 or prompts.shape[1]==0 or early_stop_num<-1 or options!=self.sampling or
            max_len!=x[0].shape[0] or x[0].shape[0]+prompts.shape[1]+1500>self.capacity):
            return self.fallback(x,x_lens,prompts,bert_feature,early_stop_num=early_stop_num,**options,**kwargs)
        m=self.model
        text=m.ar_text_embedding(x[0].unsqueeze(0))+m.bert_proj(bert_feature[0].T.unsqueeze(0))
        text=m.ar_text_position(text)
        audio=m.ar_audio_position(m.ar_audio_embedding(prompts))
        x_len,y_len=text.shape[1],audio.shape[1]
        xy=torch.cat((text,audio),dim=1)
        src_len=x_len+y_len
        mask=torch.zeros((1,self.heads,src_len,src_len),dtype=torch.bool,device=xy.device)
        mask[:,:,:x_len,x_len:]=True
        mask[:,:,x_len:,x_len:]=torch.ones((y_len,y_len),dtype=torch.bool,device=xy.device).triu(1)
        decoded,k,v=self.original.process_prompt(xy,mask,None)
        for dest,source in zip(self.keys,k):
            dest[:,:,:src_len].copy_(source.view(1,src_len,self.heads,self.head_dim).transpose(1,2))
        for dest,source in zip(self.values,v):
            dest[:,:,:src_len].copy_(source.view(1,src_len,self.heads,self.head_dim).transpose(1,2))
        logits=m.ar_predict_layer(decoded[:,-1])[:,:-1]
        token=self.sample(logits,prompts,**options)[0].long()
        self.history.fill_(prompts[0,0])
        self.history[:,:y_len].copy_(prompts)
        self.history[:,y_len:y_len+1].copy_(token)
        self.history_position.fill_(y_len+1)
        self.position.fill_(src_len)
        embedding=m.ar_audio_embedding(token)
        self.input.copy_(embedding*m.ar_audio_position.x_scale+m.ar_audio_position.alpha*m.ar_audio_position.pe[:,y_len:y_len+1])
        if early_stop_num==0:return [self.history[0,:y_len].clone()],[0]
        if not self.pipeline:
            for idx in range(1,1500):
                self.graph.replay()
                if self.stopped.item() or (early_stop_num!=-1 and idx+1>early_stop_num) or idx==1499:
                    return [self.history[0,:y_len+idx].clone()],[idx]
        else:
            generator=torch.cuda.default_generators[self.input.device.index]
            def enqueue(slot):
                self.graph.replay()
                self.host_flags[slot].copy_(self.stopped,non_blocking=True)
                self.copy_events[slot].record()
            enqueue(1)
            for idx in range(1,1500):
                limit=(early_stop_num!=-1 and idx+1>early_stop_num) or idx==1499
                if not limit:
                    offset=generator.get_offset()
                    enqueue((idx+1)%2)
                self.copy_events[idx%2].synchronize()
                if self.host_flags[idx%2].item() or limit:
                    # The speculative token is discarded. Rewind only its RNG
                    # reservation so the following waveform noise is unchanged.
                    if not limit:generator.set_offset(offset)
                    return [self.history[0,:y_len+idx].clone()],[idx]
        raise AssertionError('unreachable')
