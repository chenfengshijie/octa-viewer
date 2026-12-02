"""SAM-OCTA inference adapter preserving original LoRA checkpoint key names.

Adapted from ShellRedia/SAM-OCTA sam_lora_image_encoder.py; see NOTICE.md.
"""

import torch
from torch import nn


class _LoRA_qkv(nn.Module):
    def __init__(self, qkv, rank):
        super().__init__()
        self.qkv = qkv
        self.dim = qkv.in_features
        self.linear_a_q = nn.Linear(self.dim, rank, bias=False)
        self.linear_b_q = nn.Linear(rank, self.dim, bias=False)
        self.linear_a_v = nn.Linear(self.dim, rank, bias=False)
        self.linear_b_v = nn.Linear(rank, self.dim, bias=False)

    def forward(self, x):
        qkv = self.qkv(x)
        qkv[:, :, :, : self.dim] += self.linear_b_q(self.linear_a_q(x))
        qkv[:, :, :, -self.dim :] += self.linear_b_v(self.linear_a_v(x))
        return qkv


class LoRASam(nn.Module):
    def __init__(self, sam, rank=4):
        super().__init__()
        for block in sam.image_encoder.blocks:
            block.attn.qkv = _LoRA_qkv(block.attn.qkv, rank)
        self.sam = sam

    def forward(self, images, original_size, points=None):
        input_size = tuple(images.shape[-2:])
        features = self.sam.image_encoder(self.sam.preprocess(images))
        sparse, dense = self.sam.prompt_encoder(points=points, boxes=None, masks=None)
        logits, _ = self.sam.mask_decoder(
            image_embeddings=features,
            image_pe=self.sam.prompt_encoder.get_dense_pe(),
            sparse_prompt_embeddings=sparse,
            dense_prompt_embeddings=dense,
            multimask_output=False,
        )
        logits = self.sam.postprocess_masks(logits, input_size, original_size)
        return torch.sigmoid(logits)
