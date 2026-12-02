import { useCallback, useRef, useState } from 'react';

const UNDO_LIMIT = 50;

/**
 * 掩膜编辑器（SegmentationView / Faz3dView 共用）。
 *
 * 工作掩膜以 key（vessel/faz 的类别 key，或 faz3d 的切片号）索引，每个是
 * Uint8Array（255=前景，0=背景），存于 ref 中以避免大数组反复触发渲染；
 * 任何修改通过递增 renderVersion 通知 PaintLayer 重绘，dirty 以单调递增的
 * stateId 与 cleanStateId 基线对比判断（避免撤销后分叉产生版本号碰撞）。
 *
 * 撤销栈每条记录可包含多个 key 的快照（用于「橡皮擦除全部类别」的原子撤销）。
 */
export function useMaskEditor() {
  const masksRef = useRef({}); // key -> Uint8Array
  const dimsRef = useRef({ w: 0, h: 0 });
  const undoRef = useRef([]); // Array<{ entries: Array<{key, data}>, stateIdBefore: number }>
  const redoRef = useRef([]);
  const [version, setVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [stacks, setStacks] = useState({ undo: 0, redo: 0 });

  // 单调递增状态 ID：每次新修改分配全局唯一 ID；undo/redo 恢复历史 ID，保证精确识别“回到干净状态”
  const nextIdRef = useRef(1);
  const stateIdRef = useRef(0);
  const cleanStateIdRef = useRef(0);

  const syncDirty = useCallback(() => {
    setDirty(stateIdRef.current !== cleanStateIdRef.current);
  }, []);

  const bump = useCallback(() => {
    stateIdRef.current = nextIdRef.current++;
    setVersion(v => v + 1);
    setDirty(stateIdRef.current !== cleanStateIdRef.current);
  }, []);

  const syncStacks = useCallback(
    () => setStacks({ undo: undoRef.current.length, redo: redoRef.current.length }),
    [],
  );

  /** 清空全部工作掩膜与撤销栈（进入/退出编辑、切换样本时调用） */
  const reset = useCallback(
    (w, h) => {
      masksRef.current = {};
      undoRef.current = [];
      redoRef.current = [];
      dimsRef.current = { w, h };
      const id = nextIdRef.current++;
      stateIdRef.current = id;
      cleanStateIdRef.current = id;
      setVersion(v => v + 1);
      setDirty(false);
      syncStacks();
    },
    [syncStacks],
  );

  /** 设置（复制）某个 key 的工作掩膜（silent=true 时不改变 dirty 基线） */
  const setMask = useCallback(
    (key, data, { silent = false } = {}) => {
      masksRef.current[key] = Uint8Array.from(data);
      if (silent) {
        setVersion(v => v + 1);
      } else {
        bump();
      }
    },
    [bump],
  );

  const getMask = useCallback(key => masksRef.current[key] ?? null, []);

  /**
   * 压入多 key（或单 key）当前快照，作为一次原子撤销单元。
   * @param {string|string[]} keys
   */
  const beginStroke = useCallback(
    keys => {
      const list = Array.isArray(keys) ? keys : [keys];
      const entries = [];
      for (const key of list) {
        const cur = masksRef.current[key];
        if (cur) entries.push({ key, data: Uint8Array.from(cur) });
      }
      if (!entries.length) return false;
      undoRef.current.push({ entries, stateIdBefore: stateIdRef.current });
      if (undoRef.current.length > UNDO_LIMIT) undoRef.current.shift();
      redoRef.current = [];
      syncStacks();
      return true;
    },
    [syncStacks],
  );

  /**
   * 从 (x0,y0) 到 (x1,y1) 以半径 radius 盖圆形笔刷（erase=true 时擦除）。
   * 支持传单个 key 或 key 数组（如擦除全部类别）。
   */
  const stroke = useCallback(
    (keys, x0, y0, x1, y1, radius, erase) => {
      const { w, h } = dimsRef.current;
      if (!w) return [];
      const list = Array.isArray(keys) ? keys : [keys];
      const value = erase ? 0 : 255;
      const dist = Math.hypot(x1 - x0, y1 - y0);
      const stepLen = Math.max(0.5, Math.min(1, radius * 0.5));
      const steps = Math.max(1, Math.ceil(dist / stepLen));
      const changedKeys = [];
      for (const key of list) {
        const mask = masksRef.current[key];
        if (!mask) continue;
        let changed = false;
        for (let s = 0; s <= steps; s++) {
          const t = steps === 0 ? 0 : s / steps;
          if (stampCircle(mask, w, h, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, value)) {
            changed = true;
          }
        }
        if (changed) changedKeys.push(key);
      }
      if (changedKeys.length) bump();
      return changedKeys;
    },
    [bump],
  );

  /**
   * 套索多边形填充 / 擦除（原子撤销步骤）。
   * @param {string|string[]} keys
   * @param {Array<{x: number, y: number}>} points 影像像素坐标点集（>=3）
   * @param {boolean} erase
   * @returns {string[]} 实际发生像素变化的 key 列表
   */
  const fillPolygon = useCallback(
    (keys, points, erase) => {
      const { w, h } = dimsRef.current;
      if (!w || !points || points.length < 3) return [];
      const list = Array.isArray(keys) ? keys : [keys];
      if (!beginStroke(list)) return [];
      const value = erase ? 0 : 255;
      const changedKeys = [];
      for (const key of list) {
        const mask = masksRef.current[key];
        if (!mask) continue;
        if (rasterizePolygon(mask, w, h, points, value)) changedKeys.push(key);
      }
      if (changedKeys.length) {
        bump();
      } else {
        // 未改变任何像素，弹出无效快照避免产生空撤销步
        undoRef.current.pop();
        syncStacks();
      }
      return changedKeys;
    },
    [beginStroke, bump, syncStacks],
  );

  /**
   * 油漆桶 4 邻域泛洪填充 / 擦除连通块（原子撤销步骤）。
   * - erase=false：点击背景像素(0) 时填充封闭区域为前景(255)
   * - erase=true：点击前景像素(255) 时清除该连通块为背景(0)（可跨多类同时清除）
   * @param {string|string[]} keys
   * @param {number} x 影像像素 X
   * @param {number} y 影像像素 Y
   * @param {boolean} erase
   * @returns {string[]} 实际发生像素变化的 key 列表
   */
  const floodFill = useCallback(
    (keys, x, y, erase) => {
      const { w, h } = dimsRef.current;
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      if (!w || ix < 0 || ix >= w || iy < 0 || iy >= h) return [];
      const list = Array.isArray(keys) ? keys : [keys];
      const seedIdx = iy * w + ix;
      const targetVal = erase ? 255 : 0;
      const fillVal = erase ? 0 : 255;

      // 仅对种子像素命中的掩膜做快照，避免无意义克隆
      const hitKeys = list.filter(key => {
        const mask = masksRef.current[key];
        return mask && mask[seedIdx] === targetVal;
      });
      if (!hitKeys.length) return [];

      beginStroke(hitKeys);
      const changedKeys = [];
      for (const key of hitKeys) {
        const mask = masksRef.current[key];
        if (bfsFloodFill(mask, w, h, ix, iy, targetVal, fillVal) > 0) {
          changedKeys.push(key);
        }
      }
      if (changedKeys.length) {
        bump();
      } else {
        undoRef.current.pop();
        syncStacks();
      }
      return changedKeys;
    },
    [beginStroke, bump, syncStacks],
  );

  const undo = useCallback(() => {
    const record = undoRef.current.pop();
    if (!record) return;
    const redoEntries = record.entries.map(({ key }) => ({
      key,
      data: Uint8Array.from(masksRef.current[key]),
    }));
    redoRef.current.push({ entries: redoEntries, stateIdBefore: stateIdRef.current });
    for (const { key, data } of record.entries) {
      masksRef.current[key] = data;
    }
    stateIdRef.current = record.stateIdBefore;
    syncStacks();
    setVersion(v => v + 1);
    syncDirty();
  }, [syncDirty, syncStacks]);

  const redo = useCallback(() => {
    const record = redoRef.current.pop();
    if (!record) return;
    const undoEntries = record.entries.map(({ key }) => ({
      key,
      data: Uint8Array.from(masksRef.current[key]),
    }));
    undoRef.current.push({ entries: undoEntries, stateIdBefore: stateIdRef.current });
    for (const { key, data } of record.entries) {
      masksRef.current[key] = data;
    }
    stateIdRef.current = record.stateIdBefore;
    syncStacks();
    setVersion(v => v + 1);
    syncDirty();
  }, [syncDirty, syncStacks]);

  /**
   * 取消进行中的笔画 / 操作：弹出最后一条快照并还原，不进入重做栈。
   * 用于双指手势打断刚起的手指笔画或误触填充。
   */
  const cancelStroke = useCallback(() => {
    const record = undoRef.current.pop();
    if (!record) return;
    for (const { key, data } of record.entries) {
      masksRef.current[key] = data;
    }
    stateIdRef.current = record.stateIdBefore;
    syncStacks();
    setVersion(v => v + 1);
    syncDirty();
  }, [syncDirty, syncStacks]);

  const markClean = useCallback(() => {
    cleanStateIdRef.current = stateIdRef.current;
    setDirty(false);
  }, []);

  /** 导出某个 key 的掩膜为 base64 PNG（白前景黑背景）；全空时返回 null */
  const exportMask = useCallback(key => exportMaskPng(masksRef.current[key], dimsRef.current), []);

  /** 当前是否处于脏状态（同步读 ref，避免闭包滞后） */
  const isDirty = useCallback(() => stateIdRef.current !== cleanStateIdRef.current, []);

  return {
    masksRef,
    version,
    dirty,
    isDirty,
    canUndo: stacks.undo > 0,
    canRedo: stacks.redo > 0,
    reset,
    setMask,
    getMask,
    beginStroke,
    stroke,
    fillPolygon,
    floodFill,
    undo,
    redo,
    cancelStroke,
    markClean,
    exportMask,
  };
}

// ---------------------------------------------------------------- 光栅化与泛洪工具
function stampCircle(mask, w, h, cx, cy, r, value) {
  let changed = false;
  // 1px 笔刷（r <= 0.55）：直接落到所在像素，避免点击像素角落时漏点
  if (r <= 0.55) {
    const ix = Math.floor(cx);
    const iy = Math.floor(cy);
    if (ix >= 0 && ix < w && iy >= 0 && iy < h) {
      const idx = iy * w + ix;
      if (mask[idx] !== value) {
        mask[idx] = value;
        changed = true;
      }
    }
    return changed;
  }
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      if (dx * dx + dy * dy <= r2) {
        const idx = rowOff + x;
        if (mask[idx] !== value) {
          mask[idx] = value;
          changed = true;
        }
      }
    }
  }
  return changed;
}

/** 扫描线多边形填充（奇偶规则，以像素中心 x+0.5, y+0.5 采样） */
function rasterizePolygon(mask, w, h, points, value) {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const yStart = Math.max(0, Math.floor(minY));
  const yEnd = Math.min(h - 1, Math.ceil(maxY));
  if (yStart > yEnd) return false;

  const n = points.length;
  const xs = [];
  let changed = false;

  for (let y = yStart; y <= yEnd; y++) {
    const sy = y + 0.5;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const pi = points[i];
      const pj = points[j];
      if ((pi.y > sy) !== (pj.y > sy)) {
        const ix = pi.x + ((sy - pi.y) * (pj.x - pi.x)) / (pj.y - pi.y);
        xs.push(ix);
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const rowOff = y * w;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.ceil(xs[k] - 0.5));
      const xEnd = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = xStart; x <= xEnd; x++) {
        const idx = rowOff + x;
        if (mask[idx] !== value) {
          mask[idx] = value;
          changed = true;
        }
      }
    }
  }
  return changed;
}

/** 4 邻域队列泛洪填充 */
function bfsFloodFill(mask, w, h, sx, sy, targetVal, fillVal) {
  const start = sy * w + sx;
  if (mask[start] !== targetVal) return 0;
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  mask[start] = fillVal;
  queue[tail++] = start;
  let count = 1;

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) {
      const left = idx - 1;
      if (mask[left] === targetVal) {
        mask[left] = fillVal;
        queue[tail++] = left;
        count++;
      }
    }
    if (x + 1 < w) {
      const right = idx + 1;
      if (mask[right] === targetVal) {
        mask[right] = fillVal;
        queue[tail++] = right;
        count++;
      }
    }
    if (y > 0) {
      const up = idx - w;
      if (mask[up] === targetVal) {
        mask[up] = fillVal;
        queue[tail++] = up;
        count++;
      }
    }
    if (y + 1 < h) {
      const down = idx + w;
      if (mask[down] === targetVal) {
        mask[down] = fillVal;
        queue[tail++] = down;
        count++;
      }
    }
  }
  return count;
}

/** 从掩膜 PNG 静态 URL 加载为 Uint8Array（255/0）；失败或缺失返回全 0 掩膜 */
export async function loadMaskFromUrl(url, w, h) {
  const data = new Uint8Array(w * h);
  if (!url) return data;
  try {
    // 标注原地更新 URL 不变，必须 no-cache 防止命中浏览器旧缓存
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return data;
    const bitmap = await createImageBitmap(await res.blob());
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const px = ctx.getImageData(0, 0, w, h).data;
    for (let i = 0; i < w * h; i++) {
      if ((px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3 > 127) data[i] = 255;
    }
  } catch {
    /* 网络/解码失败时按空掩膜处理 */
  }
  return data;
}

/** Uint8Array 掩膜 -> base64 PNG（白前景黑背景）；数据缺失或全空返回 null */
export function exportMaskPng(data, { w, h }) {
  if (!data || !w) return null;
  let any = false;
  for (let i = 0; i < data.length; i++) {
    if (data[i]) {
      any = true;
      break;
    }
  }
  if (!any) return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const on = data[i] ? 255 : 0;
    img.data[i * 4] = on;
    img.data[i * 4 + 1] = on;
    img.data[i * 4 + 2] = on;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
}
