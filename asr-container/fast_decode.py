"""Fixed-shape greedy Qwen3-ASR decode on ROCm, with a startup-captured graph.

Audio encoding and prompt prefill use the original model. Only the single-token
decoder uses packed immutable weights and reusable KV scratch; no answers are cached.
"""
import os
import time

import torch
from transformers import StaticCache
from transformers.models.qwen3.modeling_qwen3 import apply_rotary_pos_emb

from asr_kernels import append_attention, greedy_head, split_attention


class GraphDecoder:
    capacity = 4096
    output_limit = 2048

    def __init__(self, model):
        self.model = model
        cfg = model.config.text_config
        shape = (cfg.hidden_size, cfg.num_attention_heads, cfg.num_key_value_heads,
                 cfg.head_dim, cfg.vocab_size, cfg.num_hidden_layers)
        if shape != (1024, 16, 8, 128, 151936, 28):
            raise ValueError('Fast ASR kernels require the pinned Qwen3-ASR-0.6B architecture')
        self.custom_attention = os.getenv('ASR_SPLIT_ATTENTION', '1') == '1'
        self.custom_head = os.getenv('ASR_FUSED_HEAD', '1') == '1'
        self.fused_cache = os.getenv('ASR_FUSED_CACHE', '1') == '1'
        self.pack_weights = os.getenv('ASR_PACK_WEIGHTS', '1') == '1'
        self.eos = set(model.generation_config.eos_token_id)
        layers = model.model.language_model.layers
        self.qkv_weights = [torch.cat([l.self_attn.q_proj.weight, l.self_attn.k_proj.weight,
                                      l.self_attn.v_proj.weight]).detach() for l in layers]
        self.gate_weights = [torch.cat([l.mlp.gate_proj.weight, l.mlp.up_proj.weight]).detach() for l in layers]
        self.cache = StaticCache(config=model.config, max_cache_len=self.capacity)
        self.cache.early_initialization(batch_size=1, num_heads=8, head_dim=128,
                                       dtype=torch.bfloat16, device=model.device)
        self.token = torch.zeros((1, 1), dtype=torch.long, device=model.device)
        self.positions = torch.zeros((1, 1), dtype=torch.long, device=model.device)
        self.arange = torch.arange(self.capacity, device=model.device)
        # Generate the exact native rotary table once, instead of recomputing
        # trigonometry with a compiler-specific approximation at every token.
        with torch.inference_mode():
            self.rotary_cos, self.rotary_sin = model.model.language_model.rotary_emb(
                model.model.language_model.embed_tokens(self.token), self.arange.unsqueeze(0))
        self.host_slots = [torch.empty((1, 1), dtype=torch.long, pin_memory=True) for _ in range(2)]
        self.copy_events = [torch.cuda.Event(blocking=True) for _ in range(2)]
        self.compiled = torch.compile(self.step, fullgraph=True, dynamic=False,
                                      options={'triton.cudagraphs': False,
                                               'emulate_precision_casts': True})
        self.graph = None
        self.last_timings = {}

    def supports(self, input_tokens, max_new_tokens):
        return 1 <= max_new_tokens <= self.output_limit and input_tokens + max_new_tokens <= self.capacity

    def step(self):
        lm = self.model.model.language_model
        hidden = lm.embed_tokens(self.token)
        position_embeddings = (self.rotary_cos.index_select(1, self.positions[0]),
                               self.rotary_sin.index_select(1, self.positions[0]))
        for i, layer in enumerate(lm.layers):
            residual = hidden
            x = layer.input_layernorm(hidden)
            if self.pack_weights:
                q, k, v = torch.nn.functional.linear(x, self.qkv_weights[i]).split([2048, 1024, 1024], -1)
            else:
                q, k, v = layer.self_attn.q_proj(x), layer.self_attn.k_proj(x), layer.self_attn.v_proj(x)
            q = layer.self_attn.q_norm(q.view(1, 1, 16, 128)).transpose(1, 2)
            k = layer.self_attn.k_norm(k.view(1, 1, 8, 128)).transpose(1, 2)
            v = v.view(1, 1, 8, 128).transpose(1, 2)
            q, k = apply_rotary_pos_emb(q, k, *position_embeddings)
            if self.custom_attention and self.fused_cache:
                out = append_attention(q, self.cache.layers[i].keys, self.cache.layers[i].values, k, v, self.positions)
            elif self.custom_attention:
                k, v = self.cache.update(k, v, i)
                out = split_attention(q, k, v, self.cache.layers[i].cumulative_length)
            else:
                k, v = self.cache.update(k, v, i)
                mask = (self.arange < self.cache.layers[i].cumulative_length).view(1, 1, 1, -1)
                out = torch.nn.functional.scaled_dot_product_attention(q, k, v, attn_mask=mask, enable_gqa=True)
            out = out.transpose(1, 2).reshape(1, 1, 2048)
            hidden = residual + layer.self_attn.o_proj(out)
            residual = hidden
            x = layer.post_attention_layernorm(hidden)
            if self.pack_weights:
                gate, up = torch.nn.functional.linear(x, self.gate_weights[i]).chunk(2, -1)
            else:
                gate, up = layer.mlp.gate_proj(x), layer.mlp.up_proj(x)
            hidden = residual + layer.mlp.down_proj(layer.mlp.act_fn(gate) * up)
        hidden = lm.norm(hidden)
        if self.custom_head:
            nxt = greedy_head(hidden, self.model.lm_head.weight)
        else:
            nxt = self.model.lm_head(hidden).argmax(dim=-1)
        self.token.copy_(nxt)
        self.positions.add_(1)

    @torch.inference_mode()
    def warm(self):
        started = time.monotonic()
        stream = torch.cuda.Stream()
        stream.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(stream):
            for _ in range(3):
                self.compiled()
        torch.cuda.current_stream().wait_stream(stream)
        self.cache.reset()
        self.positions.zero_()
        self.token.zero_()
        graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(graph):
            self.compiled()
        graph.replay()
        torch.cuda.synchronize()
        self.graph = graph
        self.cache.reset()
        return time.monotonic() - started

    @torch.inference_mode()
    def generate_tokens(self, inputs, *, max_new_tokens=2048, max_time=90):
        if self.graph is None:
            raise RuntimeError('Fast ASR decoder has not finished startup warmup')
        n = inputs['input_ids'].shape[-1]
        if inputs['input_ids'].shape[0] != 1 or not self.supports(n, max_new_tokens):
            raise ValueError('Input is outside the fast ASR decoder bounds')
        started = time.monotonic()
        # Dynamic prefill preserves the original audio encoder and prompt kernels.
        # The graph reads only the valid prefix; old scratch past it is unreachable.
        output = self.model(**inputs, use_cache=True, logits_to_keep=1, return_dict=True)
        nxt = output.logits[:, -1, :].argmax(dim=-1).view(1, 1)
        for src, dst in zip(output.past_key_values.layers, self.cache.layers):
            dst.keys[:, :, :n].copy_(src.keys)
            dst.values[:, :, :n].copy_(src.values)
            dst.cumulative_length.fill_(n)
        self.token.copy_(nxt)
        self.positions.fill_(n)
        del output
        tokens = []
        recorded = [False, False]
        self.host_slots[0].copy_(self.token, non_blocking=True)
        self.copy_events[0].record()
        recorded[0] = True
        try:
            for i in range(1, max_new_tokens):
                self.graph.replay()
                slot = i % 2
                self.host_slots[slot].copy_(self.token, non_blocking=True)
                self.copy_events[slot].record()
                recorded[slot] = True
                self.copy_events[1-slot].synchronize()
                token = int(self.host_slots[1-slot][0, 0])
                tokens.append(token)
                if token in self.eos or time.monotonic() - started > max_time:
                    break
            else:
                slot = (max_new_tokens-1) % 2
                self.copy_events[slot].synchronize()
                tokens.append(int(self.host_slots[slot][0, 0]))
        finally:
            for event, valid in zip(self.copy_events, recorded):
                if valid:
                    event.synchronize()
        return tokens
