import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { fetchBoundaryCurves } from '../../api.js';
import ImageViewer from '../ImageViewer.jsx';
import MetricCard from '../MetricCard.jsx';
import SampleInfoCard from '../SampleInfoCard.jsx';
import Slider from '../Slider.jsx';
import WorkspaceSplit from '../WorkspaceSplit.jsx';
import VersionPanel from '../annotation/VersionPanel.jsx';
import useAnnotationShortcuts from '../annotation/useAnnotationShortcuts.js';

const DEFAULT_Y = 159; // 默认停在中央凹附近（B-scan 160）
const QUICK_JUMPS = [0, 79, 159, 239, 319, 399];
const curveCache = new Map();

/**
 * 视网膜分层工作台视图（只读浏览）：
 * - 自动加载 B-scan 与 6 条层边界曲线，支持 ← / → 快捷键逐层浏览、按住 V 隐藏曲线、单条边界显隐开关
 */
export default function LayersView({
  task,
  sampleId,
  sample,
  result,
  running,
  loadVersion,
  runError,
  models,
  model,
  onModelChange,
  onReload,
  inspectorOpen,
  onCloseInspector,
}) {
  const [y, setY] = useState(DEFAULT_Y);
  const [curves, setCurves] = useState(null);
  const [visibleMap, setVisibleMap] = useState({});
  const [curvesHidden, setCurvesHidden] = useState(false);
  const [dims, setDims] = useState(null);
  const canvasRef = useRef(null);

  const sliceNo = String(y + 1).padStart(3, '0');
  const bscanUrl = sampleId ? `/data/samples/${sampleId}/vol/${sliceNo}.jpg` : null;

  useEffect(() => {
    setY(DEFAULT_Y);
    setCurves(null);
    setDims(null);
  }, [sampleId]);

  const stepY = useCallback(delta => {
    setY(prev => Math.min(399, Math.max(0, prev + delta)));
  }, []);

  const { peekHide } = useAnnotationShortcuts({
    editing: false,
    onPrevSlice: () => stepY(-1),
    onNextSlice: () => stepY(1),
    enableMaskPeek: true,
  });

  const hideAll = peekHide || curvesHidden;

  // 拉取当前行 y 的边界曲线（带缓存）
  useEffect(() => {
    if (!sampleId || !result) return undefined;
    const cacheKey = `${sampleId}:${y}`;
    if (curveCache.has(cacheKey)) {
      setCurves(curveCache.get(cacheKey));
      return undefined;
    }
    let alive = true;
    fetchBoundaryCurves(sampleId, y)
      .then(data => {
        const next = Array.isArray(data?.curves) ? data.curves : [];
        curveCache.set(cacheKey, next);
        if (alive) setCurves(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [sampleId, y, result, loadVersion]);

  // 绘制边界曲线
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !dims) return;
    const dpr = 2;
    canvas.width = dims.w * dpr;
    canvas.height = dims.h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, dims.w, dims.h);
    if (!curves || hideAll) return;
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = 0.95;
    for (const curve of curves) {
      if (visibleMap[curve.key] === false) continue;
      const points = curve.points ?? [];
      if (points.length < 2) continue;
      ctx.strokeStyle = curve.color;
      ctx.beginPath();
      const stepX = dims.w / (points.length - 1);
      points.forEach((row, i) => {
        const px = i * stepX;
        const py = Math.min(dims.h, Math.max(0, row));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
  }, [curves, dims, visibleMap, hideAll]);

  const metrics = result?.metrics ?? [];

  const canvas = (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="min-h-0 flex-1">
        <ImageViewer
          baseSrc={bscanUrl}
          loading={running}
          persistKey={task ? `${task.id}-${sampleId}` : undefined}
          stageExtra={
            bscanUrl && <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
          }
          statusBadges={
            <>
              <span className="rounded-full border border-white/15 bg-black/70 px-2.5 py-0.5 text-[11px] tabular-nums text-slate-200 backdrop-blur-sm">
                B-scan {y + 1}/400 · y={y}
              </span>
              {hideAll && (
                <span className="rounded-full border border-amber-400/40 bg-amber-950/85 px-2.5 py-0.5 text-[11px] font-medium text-amber-200 backdrop-blur-sm">
                  已隐藏曲线 (V)
                </span>
              )}
            </>
          }
          emptyText={!sampleId ? '暂无样本' : 'B-scan 加载失败或后端未就绪'}
          onBaseLoad={setDims}
        />
      </div>

      {/* 底部快捷代表切片条 */}
      {sampleId && (
        <div className="flex shrink-0 items-center justify-center gap-2 overflow-x-auto pb-0.5">
          {QUICK_JUMPS.map(jumpY => {
            const n = jumpY + 1;
            const active = jumpY === y;
            return (
              <button
                key={jumpY}
                type="button"
                onClick={() => setY(jumpY)}
                title={`跳到第 ${n} 张 B-scan`}
                className={`relative h-14 w-10 shrink-0 overflow-hidden rounded-lg border-2 bg-[#06090f] transition ${
                  active ? 'border-blue-500 ring-1 ring-blue-400/40' : 'border-white/10 opacity-60 hover:opacity-100'
                }`}
              >
                <img
                  src={`/data/samples/${sampleId}/vol/${String(n).padStart(3, '0')}.jpg`}
                  alt={`B-scan ${n}`}
                  draggable={false}
                  className="h-full w-full object-cover"
                />
                <span className="absolute inset-x-0 bottom-0 bg-black/70 text-center text-[10px] leading-4 tabular-nums text-slate-200">
                  {n}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  const inspector = (
    <>
      <div className="ws-card space-y-3 p-3.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-300">层边界浏览</h3>
          <button
            type="button"
            onClick={() => setCurvesHidden(prev => !prev)}
            className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition ${
              hideAll ? 'bg-amber-500/20 text-amber-300' : 'text-slate-400 hover:bg-white/[0.06] hover:text-slate-200'
            }`}
          >
            {hideAll ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
            {hideAll ? '已隐藏' : '原图(V)'}
          </button>
        </div>

        <Slider
          label="B-scan 切片 (← / →)"
          min={0}
          max={399}
          value={y}
          onChange={setY}
          disabled={!result}
          format={value => `第 ${value + 1} 张 / 400`}
          dark
        />

        {curves?.length > 0 && (
          <div className="space-y-1 border-t border-white/[0.08] pt-2.5">
            {curves.map(curve => {
              const on = visibleMap[curve.key] !== false;
              return (
                <button
                  key={curve.key}
                  type="button"
                  onClick={() => setVisibleMap(prev => ({ ...prev, [curve.key]: prev[curve.key] === false }))}
                  className="flex w-full items-center justify-between rounded-lg px-2 py-1 text-xs transition hover:bg-white/[0.05]"
                >
                  <span className="flex items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: curve.color, opacity: on ? 1 : 0.25 }}
                    />
                    <span className={on ? 'text-slate-200' : 'text-slate-500 line-through'}>{curve.name}</span>
                  </span>
                  {on ? (
                    <Eye className="h-3.5 w-3.5 text-slate-400" />
                  ) : (
                    <EyeOff className="h-3.5 w-3.5 text-slate-600" />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <VersionPanel
        editableTask={false}
        models={models}
        model={model}
        onModelChange={onModelChange}
        onReload={onReload}
        running={running}
        result={result}
        error={runError}
      />

      {metrics.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-semibold text-slate-400">平均深度指标</h3>
          <div className="grid grid-cols-2 gap-2">
            {metrics.map(metric => (
              <MetricCard key={metric.key} label={metric.label} value={metric.value} unit={metric.unit} dark />
            ))}
          </div>
        </div>
      )}

      <SampleInfoCard sample={sample} dark />
    </>
  );

  return (
    <WorkspaceSplit
      canvas={canvas}
      inspector={inspector}
      inspectorOpen={inspectorOpen}
      onCloseInspector={onCloseInspector}
    />
  );
}
