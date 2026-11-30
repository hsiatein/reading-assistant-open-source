"""Single-query attention kernels validated for the pinned PaddleOCR-VL model on ROCm."""
import torch
import triton
import triton.language as tl

@triton.jit
def pixel_lookup(U8,TABLE,OUT,N:tl.constexpr,B:tl.constexpr):
    i=tl.program_id(0)*B+tl.arange(0,B)
    p=tl.load(U8+i,i<N,0).to(tl.int32)
    channel=(i//196)%3
    value=tl.load(TABLE+channel*256+p)
    tl.store(OUT+i,value,i<N)

def lookup_pixels(pixels,table):
    out=torch.empty(pixels.shape,device=pixels.device,dtype=torch.bfloat16)
    pixel_lookup[(triton.cdiv(pixels.numel(),1024),)](pixels,table,out,pixels.numel(),1024)
    return out

@triton.jit
def partial(Q,K,V,LENGTH,M,L,P,QS:tl.constexpr,KS:tl.constexpr,VS:tl.constexpr,
            CAP:tl.constexpr,H:tl.constexpr,HK:tl.constexpr,D:tl.constexpr,SPLITS:tl.constexpr,B:tl.constexpr):
    h=tl.program_id(0);part=tl.program_id(1)
    n=tl.load(LENGTH);seq=part*B+tl.arange(0,B);dim=tl.arange(0,D)
    maximum=-float('inf');denom=0.;acc=tl.full((D,),0,tl.float32)
    if part*B<n:
        q=tl.load(Q+h*QS+dim).to(tl.float32)
        k=tl.load(K+(h//(H//HK))*KS+seq[:,None]*D+dim[None,:],seq[:,None]<n,0).to(tl.float32)
        score=tl.sum(k*q[None,:],axis=1)*(D**-0.5)
        score=tl.where(seq<n,score,-float('inf'))
        maximum=tl.max(score,axis=0)
        p=tl.exp(score-maximum);denom=tl.sum(p,axis=0)
        v=tl.load(V+(h//(H//HK))*VS+seq[:,None]*D+dim[None,:],seq[:,None]<n,0).to(tl.float32)
        acc=tl.sum(p[:,None]*v,axis=0)
    tl.store(M+h*SPLITS+part,maximum);tl.store(L+h*SPLITS+part,denom)
    tl.store(P+(h*SPLITS+part)*D+dim,acc)

@triton.jit
def combine(M,L,P,O,D:tl.constexpr,S:tl.constexpr):
    h=tl.program_id(0);s=tl.arange(0,S);d=tl.arange(0,D)
    m=tl.load(M+h*S+s);mx=tl.max(m,0);f=tl.exp(m-mx)
    denom=tl.sum(tl.load(L+h*S+s)*f,0)
    p=tl.load(P+(h*S+s[:,None])*D+d[None,:])
    result=tl.sum(p*f[:,None],0)/denom
    tl.store(O+h*D+d,result)

@torch.library.custom_op('reading_ocr::split_attention',mutates_args=())
def split_attention(q:torch.Tensor,k:torch.Tensor,v:torch.Tensor,length:torch.Tensor)->torch.Tensor:
    h=q.shape[1];hk=k.shape[1];cap=k.shape[2];d=q.shape[-1];b=128;s=triton.cdiv(cap,b)
    if s&(s-1):raise ValueError('power-of-two split count required')
    m=torch.empty((h,s),device=q.device,dtype=torch.float32);l=torch.empty_like(m)
    p=torch.empty((h,s,d),device=q.device,dtype=torch.float32);out=torch.empty_like(q)
    partial[(h,s)](q,k,v,length,m,l,p,q.stride(1),k.stride(1),v.stride(1),cap,h,hk,d,s,b,num_warps=4)
    combine[(h,)](m,l,p,out,d,s,num_warps=4)
    return out

@split_attention.register_fake
def _(q,k,v,length):return torch.empty_like(q)

@triton.jit
def gemv_blocks(X,W,MAX,IDX,V:tl.constexpr,K:tl.constexpr,R:tl.constexpr):
    pid=tl.program_id(0);r=pid*R+tl.arange(0,R);k=tl.arange(0,K)
    x=tl.load(X+k).to(tl.float32)
    w=tl.load(W+r[:,None]*K+k[None,:],r[:,None]<V,0).to(tl.float32)
    # Match BF16 logits and torch.argmax's lowest-index tie convention.
    score=tl.sum(w*x[None,:],axis=1).to(tl.bfloat16).to(tl.float32)
    score=tl.where(r<V,score,-float('inf'))
    best=tl.max(score,0);idx=tl.min(tl.where(score==best,r,2147483647),0)
    tl.store(MAX+pid,best);tl.store(IDX+pid,idx)

@triton.jit
def finish(MAX,IDX,OUT,N:tl.constexpr,B:tl.constexpr):
    i=tl.arange(0,B);v=tl.load(MAX+i,i<N,-float('inf'));idx=tl.load(IDX+i,i<N,2147483647)
    best=tl.max(v,0);winner=tl.min(tl.where(v==best,idx,2147483647),0);tl.store(OUT,winner)

@torch.library.custom_op('reading_ocr::greedy_head',mutates_args=())
def greedy_head(x:torch.Tensor,w:torch.Tensor)->torch.Tensor:
    v,k=w.shape;r=32;n=triton.cdiv(v,r)
    val=torch.empty(n,device=x.device,dtype=torch.float32);idx=torch.empty(n,device=x.device,dtype=torch.int32)
    output=torch.empty((1,1),device=x.device,dtype=torch.long)
    gemv_blocks[(n,)](x,w,val,idx,v,k,r,num_warps=8)
    finish[(1,)](val,idx,output,n,triton.next_power_of_2(n),num_warps=8)
    return output

@greedy_head.register_fake
def _(x,w):return torch.empty((1,1),device=x.device,dtype=torch.long)
