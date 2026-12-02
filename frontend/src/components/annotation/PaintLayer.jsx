import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useViewerInteraction } from './viewerInteraction.js';

const DIM_RATIO = 0.3; // 非当前类别掩膜的弱化透明度比例（当前类别为基准 1.0）
const OUTLINE_LIGHTEN = 0.55; // 描边色：类别色向白色提亮的比例
const RING_LIFT = 48; // 触屏作画时光标环抬离指尖的距离（px），避免手指遮挡落点
const LASSO_MIN_SCREEN_PX = 3; // 套索采样最小屏幕距离，防止过多冗余顶点

/**
 * 编辑模式的掩膜渲染 + 绘制交互层（画笔 / 橡皮 / 套索 / 油漆桶）。
 * 经 ImageViewer 的 stageExtra 进入缩放平移容器，逻辑坐标 = 影像原始像素坐标。
 *
 * @param {{
 *   dims: {w: number, h: number},
 *   entries: Array<{key: string, data: Uint8Array, color: string}>,
 *   version: number,
 *   opacity: number,
 *   hideMasks?: boolean,       // 按住 V / 工具栏开关临时隐藏全部掩膜
 *   editing: boolean,          // false 时仅渲染不绘制（如按住空格平移时）
 *   tool: 'brush'|'eraser'|'lasso'|'bucket'|'pan',
 *   brushSize: number,
 *   activeKey: string,
 *   allKeys?: string[],        // 全部可编辑类别 key（用于「擦除全部类别」）
 *   eraseAll?: boolean,        // 橡皮 / 擦除模式是否作用于全部类别
 *   subModeErase?: boolean,    // 套索 / 油漆桶的擦除模式（已合并 Alt 反转）
 *   editor: object,            // useMaskEditor 返回值
 *   onMutate?: (keys: string[]) => void, // 掩膜发生实际修改后的回调
 *   cursorColor?: string,
 *   showOutline?: boolean,
 * }} props
 */
export default function PaintLayer({
  dims,
  entries,
  version,
  opacity,
  hideMasks = false,
  editing,
  tool,
  brushSize,
  activeKey,
  allKeys,
  eraseAll = false,
  subModeErase = false,
  editor,
  onMutate,
  cursorColor,
  showOutline = false,
}) {
  const canvasRef = useRef(null);
  const drawingRef = useRef(null); // brush/eraser: {x, y}; bucket: true
  const lassoRef = useRef(null); // { points: Array<{x,y}>, lastScreenX, lastScreenY, erase, keys }
  const [lassoPreview, setLassoPreview] = useState(null); // { points, erase }
  const ringRef = useRef(null);
  const linkRef = useRef(null);
  const lastPointerRef = useRef(null); // 记录上次指针位置，[ / ] 调大小时立即刷新光标环
  const interaction = useViewerInteraction();

  // 掩膜合成渲染：其余类别按 DIM_RATIO 弱化并先画，当前类别全量 alpha + 可选描边最后画
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !dims?.w) return;
    canvas.width = dims.w;
    canvas.height = dims.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(dims.w, dims.h);
    const buf = img.data;
    const dimAlpha = Math.round(255 * DIM_RATIO);
    const { w, h } = dims;
    const top = entries.find(entry => entry?.key === activeKey);
    const layers = entries.filter(entry => entry !== top);
    if (top) layers.push(top);
    for (const entry of layers) {
      if (!entry?.data) continue;
      const mask = entry.data;
      const isActive = entry.key === activeKey;
      const [r, g, b] = hexRgb(entry.color);
      const er = Math.round(r + (255 - r) * OUTLINE_LIGHTEN);
      const eg = Math.round(g + (255 - g) * OUTLINE_LIGHTEN);
      const eb = Math.round(b + (255 - b) * OUTLINE_LIGHTEN);
      const outline = isActive && showOutline;
      for (let i = 0; i < w * h; i++) {
        if (!mask[i]) continue;
        const j = i * 4;
        if (outline && isEdge(mask, i, w, h)) {
          buf[j] = er;
          buf[j + 1] = eg;
          buf[j + 2] = eb;
        } else {
          buf[j] = r;
          buf[j + 1] = g;
          buf[j + 2] = b;
        }
        buf[j + 3] = isActive ? 255 : dimAlpha;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [dims, entries, version, activeKey, showOutline]);

  const paintActive = editing && tool !== 'pan';
  const showBrushRing = paintActive && (tool === 'brush' || tool === 'eraser');

  // 笔刷大小变化（如按 [ / ]）时立即刷新已显示的光标环，无需晃动鼠标
  useEffect(() => {
    if (!showBrushRing) {
      if (ringRef.current) ringRef.current.style.display = 'none';
      if (linkRef.current) linkRef.current.style.display = 'none';
      return;
    }
    const last = lastPointerRef.current;
    const ring = ringRef.current;
    const canvas = canvasRef.current;
    if (!last || !ring || !canvas || !dims?.w || ring.style.display === 'none') return;
    const pxPerImg = canvas.getBoundingClientRect().width / dims.w;
    const d = Math.max(8, brushSize * pxPerImg);
    const lift = last.pointerType === 'touch' ? RING_LIFT : 0;
    ring.style.width = `${d}px`;
    ring.style.height = `${d}px`;
    ring.style.left = `${last.clientX - d / 2}px`;
    ring.style.top = `${last.clientY - lift - d / 2}px`;
  }, [brushSize, showBrushRing, dims?.w]);

  // 退出编辑或切换工具时清理未完成的套索预览
  useEffect(() => {
    if (!editing || tool !== 'lasso') {
      lassoRef.current = null;
      setLassoPreview(null);
    }
  }, [editing, tool]);

  if (!dims?.w) return null;

  /** 计算本次操作的目标类别列表 */
  const resolveTargetKeys = isErase => {
    if (isErase && eraseAll && allKeys?.length > 1) return allKeys;
    return activeKey ? [activeKey] : [];
  };

  /** 屏幕坐标 -> 影像像素坐标 */
  const toImage = event => {
    const rect = canvasRef.current.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * dims.w,
      y: ((event.clientY - rect.top) / rect.height) * dims.h,
    };
  };

  /** 更新笔刷光标环 */
  const moveRing = event => {
    lastPointerRef.current = { clientX: event.clientX, clientY: event.clientY, pointerType: event.pointerType };
    if (!showBrushRing) return;
    const ring = ringRef.current;
    const canvas = canvasRef.current;
    if (!ring || !canvas) return;
    const pxPerImg = canvas.getBoundingClientRect().width / dims.w;
    const d = Math.max(8, brushSize * pxPerImg);
    const lift = event.pointerType === 'touch' ? RING_LIFT : 0;
    ring.style.width = `${d}px`;
    ring.style.height = `${d}px`;
    ring.style.left = `${event.clientX - d / 2}px`;
    ring.style.top = `${event.clientY - lift - d / 2}px`;
    ring.style.display = 'block';
    if (linkRef.current) {
      if (lift) {
        linkRef.current.style.left = `${event.clientX - 0.5}px`;
        linkRef.current.style.top = `${event.clientY - lift}px`;
        linkRef.current.style.height = `${lift}px`;
        linkRef.current.style.display = 'block';
      } else {
        linkRef.current.style.display = 'none';
      }
    }
  };

  const hideRing = () => {
    if (ringRef.current) ringRef.current.style.display = 'none';
    if (linkRef.current) linkRef.current.style.display = 'none';
  };

  /** 双指手势打断：撤销刚起的手指笔画 / 取消套索 / 撤销误触填充 */
  const cancelCurrentStroke = () => {
    if (lassoRef.current) {
      lassoRef.current = null;
      setLassoPreview(null);
      return;
    }
    if (!drawingRef.current) return;
    drawingRef.current = null;
    editor.cancelStroke?.();
    hideRing();
  };

  const applyBrush = (event, keys, isErase) => {
    const p = toImage(event);
    const prev = drawingRef.current;
    const changed = editor.stroke(
      keys,
      prev && typeof prev === 'object' ? prev.x : p.x,
      prev && typeof prev === 'object' ? prev.y : p.y,
      p.x,
      p.y,
      Math.max(0.5, brushSize / 2),
      isErase,
    );
    drawingRef.current = { x: p.x, y: p.y, keys, isErase };
    if (changed.length) onMutate?.(changed);
  };

  const strokeBlocked = event =>
    Boolean(interaction?.twoFinger) || Boolean(interaction?.penActive && event.pointerType === 'touch');

  const cursorStyle = !paintActive
    ? 'default'
    : showBrushRing
      ? 'none'
      : 'crosshair';

  const lassoPointsStr = lassoPreview?.points?.length
    ? lassoPreview.points.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')
    : '';

  const lassoStrokeColor = lassoPreview?.erase
    ? eraseAll && allKeys?.length > 1
      ? '#fbbf24'
      : '#f87171'
    : cursorColor || '#38bdf8';

  return (
    <>
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full touch-none"
        style={{
          opacity: hideMasks ? 0 : opacity,
          pointerEvents: paintActive ? 'auto' : 'none',
          cursor: cursorStyle,
          transition: 'opacity 80ms ease-out',
        }}
        onPointerDown={event => {
          if (!paintActive || event.button !== 0) return;
          if (strokeBlocked(event)) return;
          event.stopPropagation();

          if (tool === 'brush' || tool === 'eraser') {
            const isErase = tool === 'eraser';
            const keys = resolveTargetKeys(isErase);
            if (!keys.length) return;
            moveRing(event);
            event.currentTarget.setPointerCapture(event.pointerId);
            editor.beginStroke(keys);
            drawingRef.current = null;
            applyBrush(event, keys, isErase);
            if (interaction) interaction.cancelPaint = cancelCurrentStroke;
            return;
          }

          if (tool === 'lasso') {
            const isErase = subModeErase;
            const keys = resolveTargetKeys(isErase);
            if (!keys.length) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const p = toImage(event);
            lassoRef.current = {
              points: [p],
              lastScreenX: event.clientX,
              lastScreenY: event.clientY,
              erase: isErase,
              keys,
            };
            setLassoPreview({ points: [p], erase: isErase });
            if (interaction) interaction.cancelPaint = cancelCurrentStroke;
            return;
          }

          if (tool === 'bucket') {
            const isErase = subModeErase;
            const keys = resolveTargetKeys(isErase);
            if (!keys.length) return;
            const p = toImage(event);
            const changed = editor.floodFill(keys, p.x, p.y, isErase);
            if (changed.length) {
              drawingRef.current = true; // 供双指缩放落第二指时回退误触填充
              if (interaction) interaction.cancelPaint = cancelCurrentStroke;
              onMutate?.(changed);
            }
          }
        }}
        onPointerMove={event => {
          if (!paintActive) return;
          if (interaction?.twoFinger) {
            hideRing();
            return;
          }
          if (showBrushRing) moveRing(event);

          if (tool === 'lasso') {
            const cur = lassoRef.current;
            if (!cur || strokeBlocked(event)) return;
            event.stopPropagation();
            const dist = Math.hypot(event.clientX - cur.lastScreenX, event.clientY - cur.lastScreenY);
            if (dist < LASSO_MIN_SCREEN_PX) return;
            cur.lastScreenX = event.clientX;
            cur.lastScreenY = event.clientY;
            cur.points.push(toImage(event));
            setLassoPreview({ points: [...cur.points], erase: cur.erase });
            return;
          }

          if (tool === 'brush' || tool === 'eraser') {
            const cur = drawingRef.current;
            if (!cur || typeof cur !== 'object' || strokeBlocked(event)) return;
            event.stopPropagation();
            const frames = event.nativeEvent.getCoalescedEvents?.() ?? [];
            if (frames.length > 1) frames.forEach(frame => applyBrush(frame, cur.keys, cur.isErase));
            else applyBrush(event, cur.keys, cur.isErase);
          }
        }}
        onPointerUp={event => {
          if (tool === 'lasso' && lassoRef.current) {
            const cur = lassoRef.current;
            lassoRef.current = null;
            setLassoPreview(null);
            if (cur.points.length >= 3) {
              const changed = editor.fillPolygon(cur.keys, cur.points, cur.erase);
              if (changed.length) onMutate?.(changed);
            }
          }
          drawingRef.current = null;
          if (interaction) interaction.cancelPaint = null;
          if (event.pointerType === 'touch') hideRing();
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        }}
        onPointerCancel={event => {
          lassoRef.current = null;
          setLassoPreview(null);
          drawingRef.current = null;
          if (interaction) interaction.cancelPaint = null;
          hideRing();
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        }}
        onPointerLeave={hideRing}
      />

      {/* 套索实时矢量预览：高倍缩放下依然纤细锐利 */}
      {lassoPreview && lassoPreview.points.length >= 2 && (
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          viewBox={`0 0 ${dims.w} ${dims.h}`}
          preserveAspectRatio="none"
        >
          <polygon
            points={lassoPointsStr}
            fill={lassoStrokeColor}
            fillOpacity={lassoPreview.erase ? 0.16 : 0.24}
            stroke="rgba(0,0,0,0.7)"
            strokeWidth={3}
            vectorEffect="non-scaling-stroke"
          />
          <polygon
            points={lassoPointsStr}
            fill="none"
            stroke={lassoStrokeColor}
            strokeWidth={1.75}
            strokeDasharray={lassoPreview.erase ? '5 4' : 'none'}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      )}

      {showBrushRing &&
        createPortal(
          <>
            <div
              ref={linkRef}
              className="pointer-events-none fixed z-50 hidden w-px"
              style={{ backgroundColor: 'rgba(255,255,255,0.6)' }}
            />
            <div
              ref={ringRef}
              className="pointer-events-none fixed z-50 hidden rounded-full"
              style={{
                borderWidth: 2,
                borderStyle: tool === 'eraser' ? 'dashed' : 'solid',
                borderColor:
                  tool === 'eraser'
                    ? eraseAll && allKeys?.length > 1
                      ? '#fbbf24'
                      : 'rgba(255,255,255,0.9)'
                    : cursorColor || '#ffffff',
                boxShadow: '0 0 0 1px rgba(0,0,0,0.75)',
              }}
            />
          </>,
          document.body,
        )}
    </>
  );
}

function hexRgb(hex) {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

/** 掩膜边界判定：4 邻域任一为空（或越界）即为边缘，用于当前类别的高亮描边 */
function isEdge(mask, i, w, h) {
  const x = i % w;
  const y = (i / w) | 0;
  return (
    x === 0 || !mask[i - 1] ||
    x === w - 1 || !mask[i + 1] ||
    y === 0 || !mask[i - w] ||
    y === h - 1 || !mask[i + w]
  );
}
