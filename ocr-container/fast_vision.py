"""Single-image specialization; multi-image callers keep the original path."""
import types
import torch
from torch.nn import functional as F
from transformers.models.paddleocr_vl.modeling_paddleocr_vl import apply_rotary_pos_emb_vision

def single_forward(self,hidden_states,cu_seqlens,position_embeddings,max_seqlen=None,**kwargs):
    if cu_seqlens.numel()!=2:
        return self._original_forward(hidden_states,cu_seqlens,position_embeddings,max_seqlen=max_seqlen,**kwargs)
    n=hidden_states.shape[0]
    q,k,v=self.q_proj(hidden_states),self.k_proj(hidden_states),self.v_proj(hidden_states)
    q=q.view(n,self.num_heads,self.head_dim);k=k.view(n,self.num_heads,self.head_dim);v=v.view(n,self.num_heads,self.head_dim)
    q,k=apply_rotary_pos_emb_vision(q,k,*position_embeddings)
    q=q.transpose(0,1).unsqueeze(0);k=k.transpose(0,1).unsqueeze(0);v=v.transpose(0,1).unsqueeze(0)
    output=F.scaled_dot_product_attention(q,k,v,dropout_p=0.0,is_causal=False,scale=self.scaling)
    output=output.transpose(1,2).reshape(n,-1).contiguous()
    return self.out_proj(output),None

def patch_linear(self, x):
    # The processor supplies individual 14x14 patches, so this convolution
    # has exactly one output per patch and is the same linear projection.
    if x.shape[-2:] != self.kernel_size:
        return self._original_forward(x)
    return F.linear(x.flatten(1), self.weight.flatten(1), self.bias)[:, :, None, None]


def install(model):
    for module in model.modules():
        if module.__class__.__name__ == 'PaddleOCRVisionAttention':
            if not hasattr(module, '_original_forward'):
                module._original_forward = module.forward
            module.forward = types.MethodType(single_forward, module)
    conv = model.model.visual.vision_model.embeddings.patch_embedding
    if not hasattr(conv, '_original_forward'):
        conv._original_forward = conv.forward
    conv.forward = types.MethodType(patch_linear, conv)
