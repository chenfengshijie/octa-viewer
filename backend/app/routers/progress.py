"""标注进度端点：查询我的进度 / 标记样本完成。"""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app import annotations as ann
from app import progress
from app.auth import require_user

router = APIRouter(prefix="/api", tags=["progress"])


class DonePayload(BaseModel):
    done: bool


@router.get("/progress/{task_id}")
def my_progress(task_id: str, user: dict = Depends(require_user)) -> dict:
    """当前用户在该任务下的样本状态：{items: {sid: {edited, done, ...}}}。"""
    if task_id not in ann.EDITABLE_TASKS:
        raise HTTPException(status_code=400, detail=f"任务 {task_id} 不支持标注")
    return {"task_id": task_id, "items": progress.get_progress(user["username"], task_id)}


@router.put("/progress/{task_id}/{sid}")
def mark_done(task_id: str, sid: str, payload: DonePayload, user: dict = Depends(require_user)) -> dict:
    try:
        return progress.set_done(user["username"], task_id, sid, payload.done)
    except ann.AnnotationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
