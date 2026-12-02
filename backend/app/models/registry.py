"""模型注册表与分发。

ground-truth 读取数据自带标注；真实模型见 torch_models.py（LSENet / SAM-OCTA ViT-L /
vessel_v1 的大血管粗标注，权重就绪即自动可用）。接入其他 PyTorch 模型只需：
1. 在此新增 ModelInfo 条目并置 available=True、挂上 predictor、声明 tasks；
2. predictor 与 ground_truth.predict 同签名：
   (task_id: str, sample_dir: Path, sample_id: str) -> dict
   返回 overlays / prediction_url / metrics / extra 四个键。
"""
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from app.models import ground_truth, torch_models

Predictor = Callable[[str, Path, str], dict]

ALL_TASKS = ("vessel", "faz", "layers", "faz3d")


@dataclass
class ModelInfo:
    id: str
    name: str
    available: bool
    tasks: tuple[str, ...] = ALL_TASKS  # 支持的任务 id；/api/models?task_id= 按此过滤
    predictor: Predictor | None = None


REGISTRY: dict[str, ModelInfo] = {
    "ground-truth": ModelInfo("ground-truth", "Ground Truth（数据自带）", True, ALL_TASKS, ground_truth.predict),
    "unet2d": ModelInfo("unet2d", "UNet-2D", False),
    "unetpp2d": ModelInfo("unetpp2d", "UNet++ 2D", False),
    "ipnv2": ModelInfo("ipnv2", "IPN-V2 3D", False),
}
# 真实模型：是否可用取决于权重文件与 torch 是否就绪（启动时判定）
REGISTRY.update({
    m.id: ModelInfo(m.id, m.name, torch_models.is_available(m), m.tasks, torch_models.predictor(m))
    for m in torch_models.MODELS
})

_ORDER = ("ground-truth", "unet2d", "unetpp2d", "ipnv2") + tuple(m.id for m in torch_models.MODELS)


def list_models(task_id: str | None = None) -> list[dict]:
    """模型列表；给出 task_id 时只返回支持该任务的模型。"""
    return [
        {
            "id": REGISTRY[mid].id,
            "name": REGISTRY[mid].name,
            "available": REGISTRY[mid].available,
            "tasks": list(REGISTRY[mid].tasks),
        }
        for mid in _ORDER
        if task_id is None or task_id in REGISTRY[mid].tasks
    ]


def get_model(model_id: str) -> ModelInfo | None:
    return REGISTRY.get(model_id)


def dispatch(model_id: str, task_id: str, sample_dir: Path, sample_id: str) -> dict:
    """调用指定模型的 predictor；调用方须先确认 available 与任务支持。"""
    entry = REGISTRY[model_id]
    if entry.predictor is None:
        raise RuntimeError(f"模型 {model_id} 没有可用的 predictor")
    return entry.predictor(task_id, sample_dir, sample_id)
