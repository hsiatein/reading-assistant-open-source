"""Greedy OCR decoding with startup-captured GPU graphs and no result cache.

The service serializes requests. This object reuses allocations, clears its KV
scratch before each request, and never reuses another request's answer.
"""
import time

import torch
from transformers import StaticCache

from ocr_kernels import greedy_head, split_attention
from transformers.models.paddleocr_vl.modeling_paddleocr_vl import apply_rotary_pos_emb


class GraphDecoder:
    capacity = 8192
    graph_capacities = (4096, 8192)
    output_limit = 2048

    def __init__(self, model):
        self.model = model
        cfg = model.config.text_config
        shape = (cfg.hidden_size, cfg.num_attention_heads, cfg.num_key_value_heads,
                 cfg.head_dim, cfg.vocab_size, cfg.num_hidden_layers)
        if shape != (1024, 16, 2, 128, 103424, 18):
            raise ValueError('Fast OCR kernels require the pinned PaddleOCR-VL architecture')
        # Pack immutable weights once at startup. Prefill and fallback retain
        # the original modules; only the fixed-shape graph uses packed GEMVs.
        layers = model.model.language_model.layers
        self.qkv_weights = [torch.cat([l.self_attn.q_proj.weight, l.self_attn.k_proj.weight,
                                       l.self_attn.v_proj.weight]).detach() for l in layers]
        self.gate_weights = [torch.cat([l.mlp.gate_proj.weight, l.mlp.up_proj.weight]).detach() for l in layers]
        self.cache = StaticCache(config=model.config, max_cache_len=self.capacity)
        self.cache._reading_fast_decode = True
        self.cache.early_initialization(batch_size=1, num_heads=2, head_dim=128,
                                        dtype=torch.bfloat16, device=torch.device('cuda'))
        self.token = torch.zeros((1, 1), dtype=torch.long, device='cuda')
        self.positions = torch.zeros((3, 1, 1), dtype=torch.long, device='cuda')
        self.output = torch.zeros(self.output_limit + 1, dtype=torch.long, device='cuda')
        self.index = torch.ones(1, dtype=torch.long, device='cuda')
        self.host_slots = [torch.empty(1, dtype=torch.long, pin_memory=True) for _ in range(2)]
        self.copy_events = [torch.cuda.Event(blocking=True) for _ in range(2)]
        self.compiled = {cap: torch.compile(lambda cap=cap: self.step(cap), fullgraph=True, dynamic=False,
                         options={'triton.cudagraphs': False}) for cap in self.graph_capacities}
        self.graphs = {}
        self.graph = None

    def supports(self, input_tokens, max_new_tokens):
        return input_tokens >= 1 and 1 <= max_new_tokens <= self.output_limit and input_tokens + max_new_tokens - 1 <= self.capacity

    def select_capacity(self, input_tokens, max_new_tokens):
        if not self.supports(input_tokens, max_new_tokens):
            raise ValueError('Input is outside the fast OCR decoder bounds')
        return next(cap for cap in self.graph_capacities if input_tokens + max_new_tokens - 1 <= cap)

    def step(self, capacity):
        lm = self.model.model.language_model
        hidden = lm.embed_tokens(self.token)
        position_embeddings = lm.rotary_emb(hidden, self.positions)
        for i, layer in enumerate(lm.layers):
            residual = hidden
            x = layer.input_layernorm(hidden)
            q, k, v = torch.nn.functional.linear(x, self.qkv_weights[i]).split([2048, 256, 256], -1)
            q = q.view(1, 1, 16, 128).transpose(1, 2)
            k = k.view(1, 1, 2, 128).transpose(1, 2)
            v = v.view(1, 1, 2, 128).transpose(1, 2)
            q, k = apply_rotary_pos_emb(q, k, *position_embeddings)
            k, v = self.cache.update(k, v, i)
            # Both graphs share physical storage; keep the original 32-way
            # reduction for ordinary inputs and use 64 splits for long inputs.
            k, v = k[:, :, :capacity], v[:, :, :capacity]
            out = split_attention(q, k, v, self.cache.layers[i].cumulative_length)
            out = out.transpose(1, 2).reshape(1, 1, 2048)
            hidden = residual + layer.self_attn.o_proj(out)
            residual = hidden
            x = layer.post_attention_layernorm(hidden)
            gate, up = torch.nn.functional.linear(x, self.gate_weights[i]).chunk(2, -1)
            hidden = residual + layer.mlp.down_proj(layer.mlp.act_fn(gate) * up)
        hidden = lm.norm(hidden)
        nxt = greedy_head(hidden, self.model.lm_head.weight)
        self.output.index_copy_(0, self.index, nxt.reshape(-1))
        self.token.copy_(nxt)
        self.positions.add_(1)
        self.index.add_(1)

    @torch.inference_mode()
    def warm(self):
        stream = torch.cuda.Stream()
        stream.wait_stream(torch.cuda.current_stream())
        for capacity, compiled in self.compiled.items():
            stream.wait_stream(torch.cuda.current_stream())
            with torch.cuda.stream(stream):
                for _ in range(3):
                    compiled()
            torch.cuda.current_stream().wait_stream(stream)
            self.cache.reset()
            self.index.fill_(1)
            self.positions.zero_()
            self.token.zero_()
            graph = torch.cuda.CUDAGraph()
            with torch.cuda.graph(graph):
                compiled()
            graph.replay()
            torch.cuda.synchronize()
            self.graphs[capacity] = graph
            self.cache.reset()
        self.graph = self.graphs[self.graph_capacities[0]]

    @torch.inference_mode()
    def generate_tokens(self, inputs, *, max_new_tokens=2048, max_time=90, prefill_context=None):
        if self.graph is None:
            raise RuntimeError('Fast OCR decoder has not finished startup warmup')
        if inputs['input_ids'].shape[0] != 1 or not self.supports(inputs['input_ids'].shape[-1], max_new_tokens):
            raise ValueError('Input is outside the fast OCR decoder bounds')
        started = time.monotonic()
        self.graph = self.graphs[self.select_capacity(inputs['input_ids'].shape[-1], max_new_tokens)]
        self.cache.reset()
        if prefill_context is None:
            positions = self.model._prepare_position_ids_for_generation(inputs['input_ids'], dict(inputs))
            output = self.model(**inputs, position_ids=positions, past_key_values=self.cache,
                                use_cache=True, logits_to_keep=1, return_dict=True)
            logits = output.logits
        else:
            from fast_prefill import forward
            logits, positions = forward(self.model, self.cache, inputs, prefill_context)
        nxt = logits[:, -1, :].argmax(dim=-1).view(1, 1)
        self.token.copy_(nxt)
        self.output[:1].copy_(nxt.reshape(-1))
        self.positions.copy_(positions[-3:, :, -1:] + 1)
        self.index.fill_(1)
        # Queue one token ahead. CPU reads a completed pinned-memory slot while
        # the GPU can already calculate the following token. Discard lookahead
        # at EOS; never expose it or exceed the caller's output limit.
        tokens = []
        recorded = [False, False]
        self.host_slots[0].copy_(self.output[:1], non_blocking=True)
        self.copy_events[0].record()
        recorded[0] = True
        try:
            for i in range(1, max_new_tokens):
                self.graph.replay()
                slot = i % 2
                self.host_slots[slot].copy_(self.output[i:i+1], non_blocking=True)
                self.copy_events[slot].record()
                recorded[slot] = True
                self.copy_events[1-slot].synchronize()
                token = int(self.host_slots[1-slot][0])
                tokens.append(token)
                if token == 2 or time.monotonic() - started > max_time:
                    break
            else:
                slot = (max_new_tokens-1) % 2
                self.copy_events[slot].synchronize()
                tokens.append(int(self.host_slots[slot][0]))
        finally:
            # Do not release the service lock with outstanding lookahead work.
            for event, valid in zip(self.copy_events, recorded):
                if valid:
                    event.synchronize()
        return tokens
