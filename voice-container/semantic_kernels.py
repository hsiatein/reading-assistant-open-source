"""Single-query semantic attention; split over valid KV positions on ROCm."""
import torch
import triton
import triton.language as tl

BLOCK_SIZE = 128

@triton.jit
def partial(Q,K,V,LENGTH,M,L,P,QS:tl.constexpr,KS:tl.constexpr,VS:tl.constexpr,
            CAP:tl.constexpr,H:tl.constexpr,HK:tl.constexpr,D:tl.constexpr,SPLITS:tl.constexpr,B:tl.constexpr):
    h=tl.program_id(0);part=tl.program_id(1)
    n=tl.load(LENGTH)+1;seq=part*B+tl.arange(0,B);dim=tl.arange(0,D)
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

@torch.library.custom_op('reading_sovits::split_attention',mutates_args=())
def split_attention(q:torch.Tensor,k:torch.Tensor,v:torch.Tensor,length:torch.Tensor)->torch.Tensor:
    h=q.shape[1];hk=k.shape[1];cap=k.shape[2];d=q.shape[-1];b=BLOCK_SIZE;s=triton.cdiv(cap,b)
    if s&(s-1):raise ValueError('power-of-two split count required')
    m=torch.empty((h,s),device=q.device,dtype=torch.float32);l=torch.empty_like(m)
    p=torch.empty((h,s,d),device=q.device,dtype=torch.float32);out=torch.empty_like(q)
    partial[(h,s)](q,k,v,length,m,l,p,q.stride(1),k.stride(1),v.stride(1),cap,h,hk,d,s,b,num_warps=4)
    combine[(h,)](m,l,p,out,d,s,num_warps=4)
    return out

@split_attention.register_fake
def _(q,k,v,length):return torch.empty_like(q)

