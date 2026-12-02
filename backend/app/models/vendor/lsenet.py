"""LSENet inference architecture, extracted without changing tensor operations."""


import math
import torch
from torch import nn
from torch.nn import functional as F


class PatchAttention(nn.Module):

    def __init__(self, dim, patch_size=8, layer='1'):
        super(PatchAttention, self).__init__()
        self.patch_size = patch_size
        self.dim = dim
        self.layer = layer
        self.proj_q = nn.Conv2d(dim, dim, kernel_size=5, padding=2)
        self.proj_k = nn.Conv2d(dim, dim, kernel_size=5, padding=2)
        self.proj_v = nn.Conv2d(dim, dim, kernel_size=1)
        self.rel_pos_h = nn.Parameter(torch.randn(2 * patch_size - 1, dim // 2))
        self.rel_pos_w = nn.Parameter(torch.randn(2 * patch_size - 1, dim // 2))
        nn.init.normal_(self.rel_pos_h, std=0.02)
        nn.init.normal_(self.rel_pos_w, std=0.02)
        self.softmax = nn.Softmax(dim=-1)
        self.inter_q = nn.Linear(dim, dim)
        self.inter_k = nn.Linear(dim, dim)
        self.inter_v = nn.Linear(dim, dim)
        self.max_num_patches = 100
        self.rel_patch_h = nn.Parameter(torch.randn(2 * self.max_num_patches - 1, dim // 2))
        self.rel_patch_w = nn.Parameter(torch.randn(2 * self.max_num_patches - 1, dim // 2))
        nn.init.normal_(self.rel_patch_h, std=0.02)
        nn.init.normal_(self.rel_patch_w, std=0.02)

    def compute_patch_attention(self, x, P):
        (B, C, H_pad, W_pad) = x.shape
        (H_p, W_p) = (H_pad // P, W_pad // P)
        q = self.proj_q(x)
        k = self.proj_k(x)
        v = self.proj_v(x)

        def to_patch_feat(tensor):
            t = tensor.view(B, C, H_p, P, W_p, P)
            t = t.permute(0, 2, 4, 1, 3, 5).contiguous()
            t = t.view(B, H_p * W_p, C, P * P)
            return t
        (q, k, v) = map(to_patch_feat, [q, k, v])
        q = q.transpose(2, 3)
        k = k.transpose(2, 3)
        v = v.transpose(2, 3)
        scale = 1.0 / math.sqrt(C)
        attn = torch.matmul(q, k.transpose(-2, -1)) * scale
        coords = torch.arange(P, device=x.device)
        coords_h = coords.view(P, 1).expand(P, P)
        coords_w = coords.view(1, P).expand(P, P)
        coords_flatten = torch.stack([coords_h.flatten(), coords_w.flatten()], dim=1)
        rel_idx = coords_flatten[:, None, :] - coords_flatten[None, :, :]
        rel_idx_h = rel_idx[:, :, 0] + P - 1
        rel_idx_w = rel_idx[:, :, 1] + P - 1
        rel_h = self.rel_pos_h[rel_idx_h]
        rel_w = self.rel_pos_w[rel_idx_w]
        rel_pos = torch.cat([rel_h, rel_w], dim=-1)
        rel_pos_bias = rel_pos.sum(-1).unsqueeze(0).unsqueeze(0)
        attn = attn + rel_pos_bias
        attn = self.softmax(attn)
        out = torch.matmul(attn, v)
        out = out.transpose(2, 3).contiguous().view(B, H_p, W_p, C, P, P)
        out = out.permute(0, 3, 1, 4, 2, 5).contiguous().view(B, C, H_pad, W_pad)
        return out

    def forward(self, x, filename='filename'):
        (B, C, H, W) = x.shape
        P = self.patch_size
        x_input = x
        pad_h = (P - H % P) % P
        pad_w = (P - W % P) % P
        x_padded = F.pad(x, (0, pad_w, 0, pad_h))
        out_orig = self.compute_patch_attention(x_padded, P)
        shift = P // 2
        x_shifted = F.pad(x_padded, (shift, shift, shift, shift))
        (H_s, W_s) = (x_shifted.shape[2], x_shifted.shape[3])
        pad_h_s = (P - H_s % P) % P
        pad_w_s = (P - W_s % P) % P
        x_shifted = F.pad(x_shifted, (0, pad_w_s, 0, pad_h_s))
        out_shifted = self.compute_patch_attention(x_shifted, P)
        (target_H, target_W) = (out_orig.shape[2], out_orig.shape[3])
        out_shifted = out_shifted[:, :, shift:shift + target_H, shift:shift + target_W]
        out = 0.5 * (out_orig + out_shifted[:, :, :out_orig.shape[2], :out_orig.shape[3]])
        (H_p, W_p) = (out.shape[2] // P, out.shape[3] // P)
        patch_feat = x_padded.view(B, C, H_p, P, W_p, P)
        patch_feat = patch_feat.permute(0, 2, 4, 1, 3, 5).contiguous()
        patch_feat = patch_feat.view(B, H_p * W_p, C, P * P)
        patch_feat = patch_feat.mean(-1)
        q_inter = self.inter_q(patch_feat)
        k_inter = self.inter_k(patch_feat)
        v_inter = self.inter_v(patch_feat)
        coords_h = torch.arange(H_p, device=x.device)
        coords_w = torch.arange(W_p, device=x.device)
        grid_h = coords_h.repeat_interleave(W_p)
        grid_w = coords_w.repeat(H_p)
        delta_h = grid_h[None, :] - grid_h[:, None] + self.max_num_patches - 1
        delta_w = grid_w[None, :] - grid_w[:, None] + self.max_num_patches - 1
        bias_h = self.rel_patch_h[delta_h]
        bias_w = self.rel_patch_w[delta_w]
        rel_bias = torch.cat([bias_h, bias_w], dim=-1).sum(-1)
        attn_inter = torch.matmul(q_inter, k_inter.transpose(-2, -1)) / math.sqrt(C)
        attn_inter = attn_inter + rel_bias.unsqueeze(0)
        attn_inter = self.softmax(attn_inter)
        out_inter = torch.matmul(attn_inter, v_inter)
        out_inter = out_inter.view(B, H_p, W_p, C).permute(0, 3, 1, 2)
        out_inter = F.interpolate(out_inter, scale_factor=P, mode='bilinear', align_corners=False)
        out_fusion = out + out_inter
        out_fusion = F.relu(out_fusion)
        if pad_h > 0 or pad_w > 0:
            out_fusion = out_fusion[:, :, :H, :W]
        return out_fusion + x_input


class EncoderConv(nn.Module):

    def __init__(self, in_ch, out_ch):
        super(EncoderConv, self).__init__()
        self.conv = nn.Conv2d(in_ch, out_ch, 3, padding=1)
        self.gn = nn.GroupNorm(8, out_ch)
        self.relu = nn.ReLU(inplace=True)

    def forward(self, x):
        x = self.conv(x)
        x = self.gn(x)
        x = self.relu(x)
        return x


class ChannelfusionConv(nn.Module):

    def __init__(self, in_ch, out_ch):
        super(ChannelfusionConv, self).__init__()
        self.fusion_conv = nn.Sequential(nn.Conv2d(in_ch, out_ch, kernel_size=1), nn.GroupNorm(8, out_ch), nn.ReLU(inplace=True), nn.Conv2d(out_ch, out_ch, kernel_size=3, padding=1), nn.GroupNorm(8, out_ch), nn.ReLU(inplace=True))

    def forward(self, x):
        out = self.fusion_conv(x)
        return out


class MultiscaleConv(nn.Module):

    def __init__(self, in_ch, out_ch):
        super(MultiscaleConv, self).__init__()
        self.conv1 = nn.Conv2d(in_ch, out_ch // 3, kernel_size=1)
        self.conv2 = nn.Conv2d(in_ch, out_ch // 3, kernel_size=3, padding=1)
        self.conv3 = nn.Conv2d(in_ch, out_ch // 3, kernel_size=5, padding=2)
        self.gn1 = nn.GroupNorm(8, out_ch // 3)
        self.gn2 = nn.GroupNorm(8, out_ch // 3)
        self.gn3 = nn.GroupNorm(8, out_ch // 3)
        self.relu = nn.ReLU(inplace=True)

    def forward(self, x):
        x_1 = self.conv1(x)
        x_1 = self.gn1(x_1)
        x_1 = self.relu(x_1)
        x_2 = self.conv2(x)
        x_2 = self.gn2(x_2)
        x_2 = self.relu(x_2)
        x_3 = self.conv3(x)
        x_3 = self.gn3(x_3)
        x_3 = self.relu(x_3)
        x_all = torch.cat([x_1, x_2, x_3], dim=1)
        return x_all


class ChannelAttentionBlock(nn.Module):

    def __init__(self):
        super(ChannelAttentionBlock, self).__init__()
        self.gamma = nn.Parameter(torch.zeros(1))
        self.softmax = nn.Softmax(dim=-1)

    def forward(self, x):
        """
        :param x: input( BxCxHxW )
        :return: affinity value + x
        """
        (B, C, H, W) = x.size()
        proj_query = x.view(B, C, -1)
        proj_key = x.view(B, C, -1).permute(0, 2, 1)
        affinity = torch.matmul(proj_query, proj_key)
        affinity_new = self.softmax(affinity)
        proj_value = x.view(B, C, -1)
        weights = torch.matmul(affinity_new, proj_value)
        weights = weights.view(B, C, H, W)
        out = self.gamma * weights + x
        return out


class DoubleConv(nn.Module):
    """(convolution => [GN] => ReLU) * 2"""

    def __init__(self, in_channels, out_channels, kernel_1=3, kernel_2=3):
        super().__init__()
        mid_channels = out_channels
        self.double_conv = nn.Sequential(nn.Conv2d(in_channels, mid_channels, kernel_size=kernel_1, padding=kernel_1 // 2), nn.GroupNorm(8, out_channels), nn.ReLU(inplace=True), nn.Conv2d(mid_channels, out_channels, kernel_size=kernel_2, padding=kernel_2 // 2), nn.GroupNorm(8, out_channels), nn.ReLU(inplace=True))

    def forward(self, x):
        out = self.double_conv(x)
        return out


class Up(nn.Module):
    """Upscaling then double conv"""

    def __init__(self, in_channels, out_channels):
        super().__init__()
        self.up = nn.Upsample(scale_factor=2, mode='bilinear', align_corners=True)
        self.fusion = nn.Sequential(nn.Conv2d(2 * in_channels, out_channels, kernel_size=1), nn.GroupNorm(8, out_channels), nn.ReLU(inplace=True))
        self.conv = DoubleConv(out_channels, out_channels)

    def forward(self, x1, x2):
        x1 = self.up(x1)
        diffY = x2.size()[2] - x1.size()[2]
        diffX = x2.size()[3] - x1.size()[3]
        x1 = F.pad(x1, [diffX // 2, diffX - diffX // 2, diffY // 2, diffY - diffY // 2])
        x = torch.cat([x2, x1], dim=1)
        x = self.fusion(x)
        return self.conv(x)


class OutConv(nn.Module):

    def __init__(self, in_channels, out_channels):
        super(OutConv, self).__init__()
        self.conv = nn.Conv2d(in_channels, out_channels, kernel_size=11, padding=5, bias=False)

    def forward(self, x):
        return self.conv(x)


class LSENet(nn.Module):

    def __init__(self, n_channels, n_classes, patchsize):
        super(LSENet, self).__init__()
        self.n_channels = n_channels
        self.n_classes = n_classes
        self.conv1_1 = EncoderConv(1, 64)
        self.mc1 = MultiscaleConv(64, 192)
        self.ca1 = ChannelAttentionBlock()
        self.conv1_2 = ChannelfusionConv(192, 64)
        self.conv2_1 = EncoderConv(1, 64)
        self.mc2 = MultiscaleConv(64, 192)
        self.ca2 = ChannelAttentionBlock()
        self.conv2_2 = ChannelfusionConv(256, 64)
        self.conv3_1 = EncoderConv(1, 64)
        self.mc3 = MultiscaleConv(64, 192)
        self.ca3 = ChannelAttentionBlock()
        self.conv3_2 = ChannelfusionConv(256, 64)
        self.conv4_1 = EncoderConv(1, 64)
        self.mc4 = MultiscaleConv(64, 192)
        self.ca4 = ChannelAttentionBlock()
        self.conv4_2 = ChannelfusionConv(256, 64)
        self.bottleneck = DoubleConv(64, 64, 3, 3)
        self.down_selcet = nn.MaxPool2d(2)
        self.aver = nn.AvgPool2d(2)
        self.trans1 = PatchAttention(64, patchsize, layer='1')
        self.trans2 = PatchAttention(64, patchsize, layer='2')
        self.trans3 = PatchAttention(64, patchsize, layer='3')
        self.trans4 = PatchAttention(64, patchsize, layer='4')
        self.up1 = Up(64, 64)
        self.up2 = Up(64, 64)
        self.up3 = Up(64, 64)
        self.up4 = Up(64, 64)
        self.outc = OutConv(64, n_classes)
        self.sig = nn.Sigmoid()

    def forward(self, x, filename=None):
        x1_ori = x
        x1 = x1_ori
        x1_en = self.conv1_1(x1)
        x1_mc = self.mc1(x1_en)
        x1_mc_a = self.ca1(x1_mc)
        x1_fin = self.conv1_2(x1_mc_a)
        x1_down = self.down_selcet(x1_fin)
        x1_trans = self.trans1(x1_fin, filename)
        x2_ori = self.aver(x1_ori)
        x2 = x2_ori
        x2_en = self.conv2_1(x2)
        x2_mc = self.mc2(x2_en)
        x2_mc_a = self.ca2(x2_mc)
        x2_cat = torch.cat([x2_mc_a, x1_down], dim=1)
        x2_fin = self.conv2_2(x2_cat)
        x2_down = self.down_selcet(x2_fin)
        x2_trans = self.trans2(x2_fin, filename)
        x3_ori = self.aver(x2_ori)
        x3 = x3_ori
        x3_en = self.conv3_1(x3)
        x3_mc = self.mc3(x3_en)
        x3_mc_a = self.ca3(x3_mc)
        x3_cat = torch.cat([x3_mc_a, x2_down], dim=1)
        x3_fin = self.conv3_2(x3_cat)
        x3_down = self.down_selcet(x3_fin)
        x3_trans = self.trans3(x3_fin, filename)
        x4_ori = self.aver(x3_ori)
        x4 = x4_ori
        x4_en = self.conv4_1(x4)
        x4_mc = self.mc4(x4_en)
        x4_mc_a = self.ca4(x4_mc)
        x4_cat = torch.cat([x4_mc_a, x3_down], dim=1)
        x4_fin = self.conv4_2(x4_cat)
        x5 = self.down_selcet(x4_fin)
        x4_trans = self.trans4(x4_fin, filename)
        x5 = self.bottleneck(x5)
        x = self.up1(x5, x4_trans)
        x = self.up2(x, x3_trans)
        x = self.up3(x, x2_trans)
        x = self.up4(x, x1_trans)
        logits = self.outc(x)
        pre = self.sig(logits)
        return pre
