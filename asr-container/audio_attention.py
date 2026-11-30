# Copyright 2026 The HuggingFace Inc. team. All rights reserved.
# Modifications: reuse request-local window lengths for the reading assistant.
# Licensed under the Apache License, Version 2.0. See TRANSFORMERS-LICENSE.txt.
"""Avoid repeated GPU-to-CPU window-length reads in Qwen3-ASR's SDPA encoder.

Adapted from Transformers 5.17.0 modeling_qwen3_asr.py (Apache-2.0).
The projections, window boundaries, SDPA and output ordering are unchanged.
"""
from types import MethodType

import torch
from torch.nn import functional as F


def forward(self, hidden_states, cu_seqlens, max_seqlen=None, **kwargs):
    seq_length = hidden_states.shape[0]
    # cu_seqlens is newly created for each encoder invocation and shared by its
    # layers. The metadata belongs to this invocation, never to a prior input.
    lengths = getattr(cu_seqlens, '_reading_lengths', None)
    if lengths is None:
        lengths = (cu_seqlens[1:] - cu_seqlens[:-1]).tolist()
        cu_seqlens._reading_lengths = lengths
    query = self.q_proj(hidden_states).reshape(seq_length, self.num_heads, -1).transpose(0, 1).unsqueeze(0)
    key = self.k_proj(hidden_states).reshape(seq_length, self.num_heads, -1).transpose(0, 1).unsqueeze(0)
    value = self.v_proj(hidden_states).reshape(seq_length, self.num_heads, -1).transpose(0, 1).unsqueeze(0)
    splits = [torch.split(t, lengths, dim=2) for t in (query, key, value)]
    output = torch.cat([F.scaled_dot_product_attention(q, k, v, scale=self.scaling,
                        dropout_p=0.0, is_causal=False).transpose(1, 2)
                        for q, k, v in zip(*splits)], dim=1)
    return self.out_proj(output.reshape(seq_length, -1).contiguous())


def install(model):
    tower = model.model.audio_tower
    if tower.config._attn_implementation != 'sdpa':
        raise ValueError('Window metadata optimization requires SDPA')
    for layer in tower.layers:
        layer.self_attn.forward = MethodType(forward, layer.self_attn)
