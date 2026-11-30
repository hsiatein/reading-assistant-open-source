"""Exact uint8 -> BF16 conversion using the pinned processor's own lookup table.

Resize and patch order stay in the official CPU processor. Each request owns its
staging tensors; only the 768-entry normalization table lives across requests.
"""
import torch
from ocr_kernels import lookup_pixels


class PixelPreprocessor:
    def __init__(self, processor):
        ip = processor.image_processor
        probe = torch.arange(256, dtype=torch.uint8).view(1, 1, 1, 256).expand(1, 3, 1, 256).contiguous()
        values = ip.rescale_and_normalize(probe, ip.do_rescale, ip.rescale_factor,
                                          ip.do_normalize, ip.image_mean, ip.image_std)
        self.table = values.to(torch.bfloat16)[0, :, 0, :].contiguous().to('cuda')
        lookup_pixels(torch.zeros((1, 3, 14, 14), dtype=torch.uint8, device='cuda'), self.table)

    def upload(self, cpu):
        pixels = cpu.pop('pixel_values')
        if pixels.dtype != torch.uint8 or pixels.ndim != 4 or tuple(pixels.shape[1:]) != (3, 14, 14):
            raise ValueError('Exact preprocessing requires uint8 RGB 14x14 patches')
        staged = pixels.pin_memory()
        inputs = cpu.to('cuda')
        inputs['pixel_values'] = lookup_pixels(staged.to('cuda', non_blocking=True), self.table)
        # Retain pinned storage until generate_tokens finishes its queued work.
        return inputs, staged
