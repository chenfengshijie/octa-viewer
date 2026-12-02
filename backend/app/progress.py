"""标注进度：每个用户在每个任务下各样本的状态（未开始 / 已修改 / 已完成）。

- 已修改（edited）= 该用户存在标注版本（annotations 目录下有 meta.json），由文件系统实时推出；
- 已完成（done）  = 用户显式标记（「完成并下一张」），存于 data/progress/{username}.json：
  {task_id: {sample_id: {"done": true, "at": "..."}}}

progress 目录不在 /data 静态白名单内（见 main.py），不会被 URL 直接访问。
"""
import json
import threading
import time

from app import annotations as ann
from app.config import DATA_DIR

PROGRESS_DIR = DATA_DIR / "progress"

_lock = threading.Lock()  # 进度文件的读改写保护（同步端点在线程池中并发执行）


def _file(username: str):
    # username 在注册时已按 [A-Za-z0-9_中文] 校验，可安全用作文件名
    return PROGRESS_DIR / f"{username}.json"


def _load(username: str) -> dict:
    try:
        data = json.loads(_file(username).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def get_progress(username: str, task_id: str) -> dict[str, dict]:
    """返回 {sample_id: {edited, done, updated_at, done_at}}；未出现的样本即「未开始」。"""
    items: dict[str, dict] = {}
    base = ann.ANNOTATIONS_DIR
    if base.is_dir():
        for sdir in base.iterdir():
            if not sdir.is_dir():
                continue
            meta = ann.get_meta(sdir.name, task_id, username)
            if meta is not None:
                items[sdir.name] = {"edited": True, "done": False, "updated_at": meta.get("updated_at")}

    marks = _load(username).get(task_id, {})
    if isinstance(marks, dict):
        for sid, rec in marks.items():
            if not (isinstance(rec, dict) and rec.get("done")):
                continue
            item = items.setdefault(sid, {"edited": False, "done": False, "updated_at": None})
            item["done"] = True
            item["done_at"] = rec.get("at")
    return items


def set_done(username: str, task_id: str, sid: str, done: bool) -> dict:
    """标记 / 取消标记某样本为已完成。任务不可标注或样本不存在时抛 AnnotationError。"""
    ann._check_sample_task(sid, task_id)
    now = time.strftime("%Y-%m-%dT%H:%M:%S")
    with _lock:
        data = _load(username)
        marks = data.get(task_id)
        if not isinstance(marks, dict):
            marks = {}
            data[task_id] = marks
        if done:
            marks[sid] = {"done": True, "at": now}
        else:
            marks.pop(sid, None)
        PROGRESS_DIR.mkdir(parents=True, exist_ok=True)
        target = _file(username)
        tmp = target.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(target)  # 原子替换，避免并发读到半截文件
    return {"sample_id": sid, "task_id": task_id, "done": done, "at": now if done else None}
