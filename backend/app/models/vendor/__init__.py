"""模型网络定义（纯架构代码，不含推理协议）。

来源：平台 octa-backend/octa/inference/vendor（2026-12-01 同步），文件内容保持原样：
- lsenet.py / vessel.py：LSENet 与 VesselUNet
- sam/：Meta SAM-OCTA 用到的 ViT 编码器 / 解码器子集（Apache-2.0）
- lora.py：SAM-OCTA 的 rank-4 LoRA 适配器

torch 仅在这里被导入；没有 torch 的环境（本地演示）不会加载本包。
"""
