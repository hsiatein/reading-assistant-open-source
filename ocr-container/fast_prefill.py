"""Single-image, unpadded, empty-cache prefill with CPU geometry planning.

The checks run before any GPU upload. The arithmetic modules stay identical to
Transformers; direct layer traversal avoids its generic GPU scalar decisions.
"""
import torch
from transformers.vision_utils import (get_vision_attention_seqlens,
    get_vision_interpolation_indices_and_weights, get_vision_position_ids)


def plan(model, cpu):
    ids, grid = cpu['input_ids'], cpu['image_grid_thw']
    if ids.device.type != 'cpu' or grid.device.type != 'cpu':
        raise ValueError('Prefill geometry must be planned before device upload')
    if ids.shape[0] != 1 or grid.shape != (1, 3) or int(grid[0, 0]) != 1:
        return None
    mask = cpu.get('attention_mask')
    if mask is not None and not bool(mask.all()):
        return None
    core = model.model
    if core.language_model.config._attn_implementation != 'sdpa':
        return None
    _, gh, gw = grid[0].tolist()
    if gh % 2 or gw % 2 or core.projector.merge_kernel_size != (2, 2):
        return None
    positions = (ids[0] == model.config.image_token_id).nonzero().flatten()
    n_image = gh * gw // 4
    if len(positions) != n_image or n_image == 0:
        return None
    start = int(positions[0])
    if not torch.equal(positions, torch.arange(start, start + n_image)):
        return None
    emb = core.visual.vision_model.embeddings
    idx, weights = get_vision_interpolation_indices_and_weights(grid,
        num_grid_per_side=emb.num_grid_per_side, mode=emb.interpolation_mode,
        align_corners=emb.interpolation_align_corners, spatial_merge_size=1)
    cu, _ = get_vision_attention_seqlens(grid, core.visual.config)
    tensors = dict(positions=model._prepare_position_ids_for_generation(ids, dict(cpu)),
                   vision_positions=get_vision_position_ids(grid, 1), cu=cu, idx=idx, weights=weights)
    staged = {k: v.pin_memory() for k, v in tensors.items()}
    return dict(gh=gh, gw=gw, start=start, n_image=n_image, grid=grid,
                gpu={k: v.to('cuda', non_blocking=True) for k, v in staged.items()}, keep=staged)


@torch.inference_mode()
def forward(model, cache, inputs, context):
    # Caller resets every layer's KV and cumulative length immediately before
    # this function. SDPA then attends causally over exactly the prompt length.
    core = model.model
    lm = core.language_model
    g = context['gpu']
    vis = core.visual(pixel_values=inputs['pixel_values'].to(core.visual.dtype).unsqueeze(0),
        grid_thw=context['grid'], position_ids=g['vision_positions'], cu_seqlens=g['cu'],
        interp_indices=g['idx'], interp_weights=g['weights'])
    pj = core.projector
    x = pj.pre_norm(vis.last_hidden_state)
    gh, gw, d = context['gh'], context['gw'], x.shape[-1]
    x = x.reshape(1, gh // 2, 2, gw // 2, 2, d).transpose(2, 3).reshape(gh * gw // 4, 4 * d)
    image = pj.linear_2(pj.act(pj.linear_1(x)))
    hidden = lm.embed_tokens(inputs['input_ids'])
    start = context['start']
    hidden[:, start:start + context['n_image']] = image.to(hidden.dtype)
    positions = g['positions']
    if positions.shape[0] != 4:
        raise ValueError('Expected text plus three visual position axes')
    rotary = lm.rotary_emb(hidden, position_ids=positions[1:])
    for layer in lm.layers:
        hidden = layer(hidden, attention_mask=None, position_embeddings=rotary,
                       position_ids=positions[0], past_key_values=cache, use_cache=True)
    return model.lm_head(lm.norm(hidden)[:, -1:, :]), positions
