"""真实模型推理（PyTorch）：LSENet / SAM-OCTA ViT-L / vessel_v1 → 大血管粗标注。

推理协议与平台 octa-backend/octa/inference/runtime.py 的内置适配器逐项对齐
（输入投影与通道顺序、/255 归一化、阈值、大视场分块），同一权重在两套后端输出一致。
产出的掩膜以 overlays 下发：前端选中模型后进入标注，即以模型掩膜为起点修改，再保存为自己的版本。

torch 仅在首次推理时导入；网络按「适配器 + 权重」懒加载并常驻显存；同步端点跑在线程池，
模型加载与 GPU 推理用同一把锁串行化。predictor 签名与 ground_truth.predict 相同：
(task_id, sample_dir, sample_id) -> dict，返回 overlays / prediction_url / metrics / extra。
"""
import importlib.util
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from app.config import CACHE_DIR, MODEL_DEVICE, MODEL_ROOT
from app.models.ground_truth import VESSEL_CLASSES
from app.taskdefs import CLASSES

# 样本目录（prep_data.py 产物）中的投影文件 ↔ 模型输入协议中的投影名
_PROJ_FILES = {
    "OCTA(FULL)": "proj_octa.png",
    "OCTA(ILM_OPL)": "proj_octa_ilm_opl.png",
    "OCTA(OPL_BM)": "proj_octa_opl_bm.png",
}
_SAM_CHANNELS = ("OCTA(OPL_BM)", "OCTA(ILM_OPL)", "OCTA(FULL)")  # SAM-OCTA 三通道顺序
_SINGLE_CHANNEL = "OCTA(ILM_OPL)"  # LSENet / vessel_v1 的单通道输入
_SAM_INPUT = 1024  # ViT-L 编码器画布；作者 Global 协议每次推理传一个内部负点
_SENTINEL = (-100.0, -100.0)

# 视场 → (该视场的 enface 边长 px, 物理视场 mm)
FOV = {"3M": (304, 3.0), "6M": (400, 6.0), "12M": (448, 12.0)}
PROTOCOL_TAG = "v1"  # 推理协议版本：进入缓存文件名，协议变更后旧缓存自动失效


@dataclass(frozen=True)
class TorchModel:
    id: str
    name: str
    adapter: str  # lsenet | sam_vit_l | vessel_v1
    fov: str  # 训练视场
    weight: str  # 相对 MODEL_ROOT 的权重路径
    threshold: float
    tasks: tuple[str, ...] = ("vessel",)
    out_key: str = "largevessel"


# 权重与 octa-backend 登记的 5 个可用版本一致（docs/model_onboarding_20261124.md）
MODELS: tuple[TorchModel, ...] = (
    TorchModel("lsenet-6m", "LSENet 6M", "lsenet", "6M", "LSENet_ckpt_code/6mm/lsenet_best.pth", 0.5),
    TorchModel("sam-vitl-6m", "SAM-OCTA ViT-L 6M RV", "sam_vit_l", "6M",
               "OCTA500_Vessel_Preannotation_v1/weights/vit_l_rv.pth", 0.8),
    TorchModel("vessel-v1-3m", "vessel_v1 3M（半监督）", "vessel_v1", "3M",
               "OCTA500_Vessel_Preannotation_v1/weights/vessel_v1.pt", 0.5),
    TorchModel("lsenet-3m", "LSENet 3M", "lsenet", "3M", "LSENet_ckpt_code/3mm/lsenet_best.pth", 0.5),
    TorchModel("sam-vitl-3m", "SAM-OCTA ViT-L 3M RV", "sam_vit_l", "3M",
               "OCTA500_Vessel_Preannotation_v1/weights/vit_l_rv.pth", 0.8),
)

_lock = threading.Lock()  # 模型加载 + GPU 推理串行化
_nets: dict[tuple[str, str], object] = {}
_device: str | None = None
_torch_installed: bool | None = None


def weight_path(spec: TorchModel) -> Path:
    return MODEL_ROOT / spec.weight


def is_available(spec: TorchModel) -> bool:
    """权重文件存在且环境里装了 torch（只做模块探测，不实际导入）。"""
    global _torch_installed
    if _torch_installed is None:
        _torch_installed = importlib.util.find_spec("torch") is not None
    return _torch_installed and weight_path(spec).is_file()


# ---------------------------------------------------------------- 模型加载
def _resolve_device() -> str:
    global _device
    if _device is None:
        import torch

        want = MODEL_DEVICE if MODEL_DEVICE == "cpu" or MODEL_DEVICE.startswith("cuda") else "cpu"
        try:
            ok = want == "cpu" or (torch.cuda.is_available() and int(want[5:] or 0) < torch.cuda.device_count())
        except ValueError:
            ok = False
        _device = want if ok else "cpu"
    return _device


def _load(spec: TorchModel) -> object:
    """按「适配器 + 权重」缓存网络；ViT-L 3M/6M 共用同一权重，只加载一次。"""
    key = (spec.adapter, spec.weight)
    if key not in _nets:
        import torch

        torch.set_num_threads(4)
        state = torch.load(weight_path(spec), map_location="cpu", weights_only=True)
        if spec.adapter == "sam_vit_l":
            from app.models.vendor.lora import LoRASam
            from app.models.vendor.sam.build_sam import build_sam_vit_l

            if all(k.startswith("module.") for k in state):  # 作者发布包的 DataParallel 包装
                state = {k[len("module."):]: v for k, v in state.items()}
            net = LoRASam(build_sam_vit_l(), rank=4)
        elif spec.adapter == "lsenet":
            from app.models.vendor.lsenet import LSENet

            net = LSENet(n_channels=1, n_classes=1, patchsize=15 if spec.fov == "3M" else 20)
        else:
            from app.models.vendor.vessel import VesselUNet

            net = VesselUNet()
        net.load_state_dict(state, strict=True)
        net.eval().requires_grad_(False)
        net.to(_resolve_device())
        _nets[key] = net
    return _nets[key]


# ---------------------------------------------------------------- 输入读取
def _read_gray(sdir: Path, name: str) -> np.ndarray | None:
    try:
        with Image.open(sdir / name) as im:
            return np.array(im.convert("L"), dtype=np.uint8)
    except (OSError, ValueError):
        return None


def _projection(sdir: Path, key: str) -> tuple[np.ndarray | None, bool]:
    """读协议投影；ILM_OPL / OPL_BM 缺失时回落 OCTA(FULL)（旧版 prep_data 只导出了 FULL）。"""
    arr = _read_gray(sdir, _PROJ_FILES[key])
    if arr is None and key != "OCTA(FULL)":
        return _read_gray(sdir, _PROJ_FILES["OCTA(FULL)"]), True
    return arr, False


def _image_fov(side: int) -> tuple[str, int, float]:
    """由 enface 边长推断 (视场名, 该视场标准边长, 物理视场 mm)：精确命中，否则取最接近的。"""
    name = min(FOV, key=lambda k: abs(FOV[k][0] - side))
    return name, *FOV[name]


def _tile_positions(length: int, tile: int, stride: int) -> list[int]:
    positions = list(range(0, max(length - tile, 0) + 1, stride))
    last = max(length - tile, 0)
    if not positions or positions[-1] != last:
        positions.append(last)
    return positions


# ---------------------------------------------------------------- 推理
def _infer(spec: TorchModel, sdir: Path) -> tuple[np.ndarray, dict]:
    """返回与输入同尺寸的前景概率图 (H, W) float32 及推理信息。调用方须持锁。"""
    import torch
    from torch.nn import functional as F

    device = _resolve_device()
    load_started = time.perf_counter()
    net = _load(spec)
    load_ms = int((time.perf_counter() - load_started) * 1000)
    warnings: list[str] = []
    if device != MODEL_DEVICE:
        warnings.append(f"GPU 不可用，已改用 CPU 推理（{device}）")
    info: dict = {"model": spec.id, "adapter": spec.adapter, "fov": spec.fov,
                  "threshold": spec.threshold, "device": device, "load_ms": load_ms}
    tiling = None
    bilinear = dict(mode="bilinear", align_corners=False, antialias=True)

    started = time.perf_counter()
    with torch.inference_mode():
        if spec.adapter == "sam_vit_l":
            channels, fallback = [], False
            for key in _SAM_CHANNELS:
                arr, fb = _projection(sdir, key)
                fallback |= fb
                channels.append(arr)
            if any(c is None for c in channels):
                raise RuntimeError(f"样本 {sdir.name} 缺少 OCTA 投影图，无法运行 {spec.id}")
            if fallback:
                warnings.append("样本缺少 OCTA(ILM_OPL)/OCTA(OPL_BM) 投影，已用 OCTA(FULL) 代替")
            stacked = np.stack(channels, 0).astype(np.float32)
            h, w = stacked.shape[1:]
            fov_name, _, fov_mm = _image_fov(max(h, w))
            if fov_name != spec.fov:
                warnings.append(f"模型视场 {spec.fov} 与图像视场 {fov_name} 不一致（跨视场推理，结果仅供参考）")
            label = torch.zeros((1, 1), dtype=torch.int64, device=device)

            def coords(sx: float, sy: float):
                c = torch.tensor([[_SENTINEL]], dtype=torch.float32, device=device)
                c[..., 0] *= sx
                c[..., 1] *= sy
                return c

            if fov_mm > 6.0:
                # 大视场（12M）：按 6 mm 物理尺度切 224 px 块，逐块放大到 1024 送编码器，概率取平均
                tile = min(224, h, w)
                stride = max(1, round(tile * 0.75))
                p_sum = np.zeros((h, w), np.float32)
                p_cnt = np.zeros((h, w), np.float32)
                for top in _tile_positions(h, tile, stride):
                    for left in _tile_positions(w, tile, stride):
                        t = torch.from_numpy(stacked[:, top:top + tile, left:left + tile]).unsqueeze(0).to(device)
                        t = F.interpolate(t, (_SAM_INPUT, _SAM_INPUT), **bilinear)
                        p = net(t, (tile, tile), (coords(_SAM_INPUT / tile, _SAM_INPUT / tile), label))
                        p_sum[top:top + tile, left:left + tile] += p[0, 0].float().cpu().numpy()
                        p_cnt[top:top + tile, left:left + tile] += 1
                probability = p_sum / p_cnt
                tiling = {"strategy": "sam_6mm_tiles", "tile": tile, "stride": stride}
            else:
                scale = _SAM_INPUT / max(h, w)
                target = (int(h * scale + 0.5), int(w * scale + 0.5))
                t = torch.from_numpy(stacked).unsqueeze(0).to(device)
                t = F.interpolate(t, target, **bilinear)
                probability = net(t, (h, w), (coords(target[1] / w, target[0] / h), label))[0, 0] \
                    .float().cpu().numpy().copy()
            info["input_projections"] = list(_SAM_CHANNELS)
        else:
            arr, fallback = _projection(sdir, _SINGLE_CHANNEL)
            if arr is None:
                raise RuntimeError(f"样本 {sdir.name} 缺少 OCTA 投影图，无法运行 {spec.id}")
            if fallback:
                warnings.append("样本缺少 OCTA(ILM_OPL) 投影，已用 OCTA(FULL) 代替")
            array = arr.astype(np.float32) / 255.0
            h, w = array.shape
            native, model_mm = FOV[spec.fov]
            fov_name, _, fov_mm = _image_fov(max(h, w))
            if fov_name != spec.fov:
                warnings.append(f"模型视场 {spec.fov} 与图像视场 {fov_name} 不一致（跨视场推理，结果仅供参考）")

            def forward(t):
                out = net(t)
                return out.sigmoid() if spec.adapter == "vessel_v1" else out  # LSENet 自带 sigmoid

            if fov_mm > model_mm:
                # 图像视场大于模型视场：按模型物理视场分块，块内缩放到模型原生尺寸，概率图缩回后取平均
                tile = round(model_mm * max(h, w) / fov_mm)
                stride = max(1, round(tile * 0.75))
                p_sum = np.zeros((h, w), np.float32)
                p_cnt = np.zeros((h, w), np.float32)
                for top in _tile_positions(h, tile, stride):
                    for left in _tile_positions(w, tile, stride):
                        t = torch.from_numpy(array[top:top + tile, left:left + tile])[None, None].to(device)
                        t = F.interpolate(t, (native, native), **bilinear)
                        p = forward(t)[0, 0].float().cpu()
                        p = F.interpolate(p[None, None], (tile, tile), **bilinear)[0, 0].numpy()
                        p_sum[top:top + tile, left:left + tile] += p
                        p_cnt[top:top + tile, left:left + tile] += 1
                probability = p_sum / p_cnt
                tiling = {"strategy": "native_fov_tiles_resize", "tile": tile, "stride": stride,
                          "model_side": native}
            elif (h, w) != (native, native):
                # 图像视场不大于模型视场：整图缩放到模型原生尺寸，输出缩放回原图
                t = torch.from_numpy(array)[None, None].to(device)
                t = F.interpolate(t, (native, native), **bilinear)
                probability = F.interpolate(forward(t), (h, w), **bilinear)[0, 0].float().cpu().numpy()
            else:
                t = torch.from_numpy(array)[None, None].to(device)
                probability = forward(t)[0, 0].float().cpu().numpy().copy()
            info["input_projections"] = [_SINGLE_CHANNEL]

    if device.startswith("cuda"):
        torch.cuda.synchronize()
    info["infer_ms"] = int((time.perf_counter() - started) * 1000)
    info["tiling"] = tiling
    info["warnings"] = warnings
    return probability.astype(np.float32), info


# ---------------------------------------------------------------- predictor
def _metric(key: str, label: str, value, unit: str) -> dict:
    return {"key": key, "label": label, "value": value, "unit": unit}


def predictor(spec: TorchModel):
    """生成与 ground_truth.predict 同签名的 predictor；结果按样本缓存在 data/cache/{sid}/。"""
    cls = CLASSES[spec.out_key]
    filename = f"{spec.id}_{spec.out_key}_{PROTOCOL_TAG}.png"

    def predict(task_id: str, sample_dir: Path, sample_id: str) -> dict:
        if task_id not in spec.tasks:
            raise RuntimeError(f"模型 {spec.id} 不支持任务 {task_id}")
        with _lock:
            path = CACHE_DIR / sample_id / filename
            cached = path.is_file()
            if cached:  # 权重与协议固定，同一 (模型, 样本) 的结果不会变化
                with Image.open(path) as im:
                    mask = np.array(im.convert("L")) > 0
                info = {"model": spec.id, "adapter": spec.adapter, "fov": spec.fov, "cached": True}
            else:
                probability, info = _infer(spec, sample_dir)
                if spec.adapter == "vessel_v1":  # 与 octa-backend 一致：vessel_v1 用 >=，其余用 >
                    mask = probability >= spec.threshold
                else:
                    mask = probability > spec.threshold
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
                Image.fromarray(np.where(mask, 255, 0).astype(np.uint8)).save(tmp, format="PNG")
                os.replace(tmp, path)  # 原子落盘，避免并发读到半截文件
        density = round(float(np.count_nonzero(mask)) / mask.size * 100, 2)
        if not mask.any():
            info.setdefault("warnings", []).append("模型预测为空，需人工标注")
        # 指标列表与 GT 的 vessel 任务对齐：模型只给出大血管，其余类别为 null
        metrics = [
            _metric(f"{c['key']}_density", f"{c['name']}密度", density if c["key"] == spec.out_key else None, "%")
            for c in VESSEL_CLASSES
        ]
        metrics.append(_metric("vessel_density", "全血管密度", density, "%"))
        return {
            "overlays": [{**cls, "mask_url": f"/data/cache/{sample_id}/{filename}"}],
            "prediction_url": None,
            "metrics": metrics,
            "extra": {"model": info},
        }

    return predict
