"""全局路径与物理常量配置。

部署时可用的环境变量（均有默认值，本地开发无需设置）：
- OCTA_DATA_DIR          数据根目录（index.json / samples / annotations / cache），
                         每个数据集一份，按实例启动
- OCTA_FRONTEND_DIST     前端构建产物目录
- OCTA_PIXEL_MM          enface 每像素物理尺寸（默认 OCTA-500 6mm：0.015 mm/px）
- OCTA_MODEL_ROOT        真实模型权重根目录（见 models/torch_models.py）
- OCTA_INFER_DEVICE      推理设备，cuda:N 或 cpu；GPU 不可用时自动回落 cpu
"""
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent  # backend/
DATA_DIR = Path(os.environ.get("OCTA_DATA_DIR") or BASE_DIR / "data").resolve()
SAMPLES_DIR = DATA_DIR / "samples"
CACHE_DIR = DATA_DIR / "cache"
INDEX_FILE = DATA_DIR / "index.json"

# 前端构建产物（存在则挂到 / 并做 SPA fallback）
FRONTEND_DIST = Path(os.environ.get("OCTA_FRONTEND_DIST") or BASE_DIR.parent / "frontend" / "dist").resolve()

MODEL_ROOT = Path(os.environ.get("OCTA_MODEL_ROOT") or "/srv/octa/models")
MODEL_DEVICE = os.environ.get("OCTA_INFER_DEVICE") or "cuda:0"

# ---- 物理尺度换算 ----
# enface 6mm FOV / 400px -> 每像素 0.015mm
PIXEL_MM = float(os.environ.get("OCTA_PIXEL_MM") or 0.015)
# FAZ 面积：像素数 x 单像素面积(mm^2)
PIXEL_AREA_MM2 = PIXEL_MM * PIXEL_MM  # 0.000225
# FAZ 3D：x/y 向 0.015mm，z 向按 640 采样覆盖约 2mm 深度 -> 单体素 0.003125 mm^3
VOXEL_MM3 = 0.003125

# 体数据维度
VOLUME_INFO = {"n_slices": 400, "depth": 640, "width": 400}
