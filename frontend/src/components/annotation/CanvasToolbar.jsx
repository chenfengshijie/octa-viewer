import { useEffect, useState } from 'react';
import {
  Brush,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Eraser,
  Eye,
  EyeOff,
  Hand,
  Lasso,
  Layers,
  PaintBucket,
  Redo2,
  Save,
  Undo2,
} from 'lucide-react';

const TOOLS = [
  { key: 'brush', icon: Brush, label: '画笔', keyHint: 'B' },
  { key: 'eraser', icon: Eraser, label: '橡皮', keyHint: 'E' },
  { key: 'lasso', icon: Lasso, label: '套索', keyHint: 'L' },
  { key: 'bucket', icon: PaintBucket, label: '填充', keyHint: 'G' },
  { key: 'pan', icon: Hand, label: '拖动', keyHint: 'H' },
];

const BRUSH_PRESETS = [1, 3, 6, 12, 24, 40];

/**
 * 画布底部悬浮工具栏（桌面键鼠与 iPad/手机统一展示）。
 * - 编辑态：撤销/重做 · 5 工具 · 上下文选项（笔刷大小/擦除全部/填充擦除切换）· 类别选择 · 隐藏掩膜(V) · OCTA/OCT(O) · 分屏 · 切片步进 · 保存
 * - 只读态：精简为 隐藏掩膜(V) · OCTA/OCT(O) · 分屏 · 切片步进（便于对照查看）
 */
export default function CanvasToolbar({
  visible = true,
  editing = false,
  tool = 'brush',
  onToolChange,
  brushSize = 16,
  onBrushSizeChange,
  eraseAll = false,
  onToggleEraseAll,
  subModeErase = false,
  effectiveSubModeErase = false,
  onSubModeEraseChange,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  classes = null,
  activeClass = null,
  onClassChange,
  masksHidden = false,
  onToggleMasksHidden,
  baseMode = null, // 'octa' | 'oct' | null（null 表示无底图切换）
  onToggleBaseMode,
  splitView = false,
  onToggleSplitView,
  showSplitToggle = false,
  dirty = false,
  saving = false,
  onSave,
  slice = null, // {n, total, onChange}
}) {
  const [pop, setPop] = useState(null); // 'brush' | 'class' | null

  useEffect(() => {
    if (!visible) setPop(null);
  }, [visible]);

  if (!visible) return null;

  const multiClass = Boolean(classes && classes.length > 1);
  const activeClassDef = classes?.find(c => c.key === activeClass);
  const showBrushControl = editing && (tool === 'brush' || tool === 'eraser');
  const showSubModeControl = editing && (tool === 'lasso' || tool === 'bucket');
  const showEraseAllControl =
    editing && multiClass && (tool === 'eraser' || (showSubModeControl && effectiveSubModeErase));

  const iconBtn = (active, disabled, tone = 'blue') =>
    `inline-flex h-9 w-9 coarse:h-10 coarse:w-10 shrink-0 items-center justify-center rounded-xl transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-35 ${
      active
        ? tone === 'amber'
          ? 'bg-amber-500/90 text-slate-950 shadow-sm'
          : tone === 'red'
            ? 'bg-red-500/90 text-white shadow-sm'
            : 'bg-blue-600 text-white shadow-sm'
        : disabled
          ? 'text-slate-500'
          : 'text-slate-300 hover:bg-white/10 hover:text-white'
    }`;

  return (
    <div
      data-viewer-hud
      className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-2"
      onPointerDown={event => event.stopPropagation()}
    >
      {pop && (
        <button
          type="button"
          aria-label="关闭弹层"
          onClick={() => setPop(null)}
          className="pointer-events-auto fixed inset-0 cursor-default"
        />
      )}

      <div className="pointer-events-auto relative flex max-w-full flex-wrap items-center justify-center gap-0.5 rounded-2xl border border-white/15 bg-slate-900/92 p-1 shadow-2xl backdrop-blur-md">
        {editing && (
          <>
            {/* 撤销 / 重做 */}
            <button
              type="button"
              title="撤销 (Ctrl+Z)"
              disabled={!canUndo}
              onClick={onUndo}
              className={iconBtn(false, !canUndo)}
            >
              <Undo2 className="h-4 w-4 coarse:h-5 coarse:w-5" />
            </button>
            <button
              type="button"
              title="重做 (Ctrl+Shift+Z)"
              disabled={!canRedo}
              onClick={onRedo}
              className={iconBtn(false, !canRedo)}
            >
              <Redo2 className="h-4 w-4 coarse:h-5 coarse:w-5" />
            </button>

            <span className="mx-0.5 h-5 w-px shrink-0 bg-white/15" />

            {/* 5 绘制工具 */}
            {TOOLS.map(({ key, icon: Icon, label, keyHint }) => (
              <button
                key={key}
                type="button"
                title={`${label} (${keyHint})`}
                onClick={() => {
                  onToolChange?.(key);
                  setPop(null);
                }}
                className={iconBtn(tool === key, false)}
              >
                <Icon className="h-4 w-4 coarse:h-5 coarse:w-5" />
              </button>
            ))}

            <span className="mx-0.5 h-5 w-px shrink-0 bg-white/15" />

            {/* 笔刷大小（画笔 / 橡皮时显示） */}
            {showBrushControl && (
              <button
                type="button"
                title="笔刷大小（[ / ] 调节）"
                onClick={() => setPop(prev => (prev === 'brush' ? null : 'brush'))}
                className={`inline-flex h-9 coarse:h-10 shrink-0 items-center gap-1.5 rounded-xl px-2 text-xs tabular-nums transition ${
                  pop === 'brush' ? 'bg-white/15 text-white' : 'text-slate-200 hover:bg-white/10'
                }`}
              >
                <span
                  className={`inline-block rounded-full ${
                    tool === 'eraser' ? 'border border-dashed border-slate-200' : 'bg-slate-200'
                  }`}
                  style={{
                    width: `${Math.max(5, Math.min(16, brushSize / 2.5))}px`,
                    height: `${Math.max(5, Math.min(16, brushSize / 2.5))}px`,
                  }}
                />
                <span className="hidden sm:inline">{brushSize}px</span>
              </button>
            )}

            {/* 套索 / 油漆桶：填充 / 擦除模式切换（iPad 可直接点按，桌面也可按住 Alt 临时反转） */}
            {showSubModeControl && (
              <div
                className="flex items-center rounded-xl bg-white/[0.06] p-0.5 text-[11px] font-medium"
                title="桌面端也可按住 Alt 临时反转"
              >
                <button
                  type="button"
                  onClick={() => onSubModeEraseChange?.(false)}
                  className={`h-8 coarse:h-9 rounded-lg px-2 transition ${
                    !effectiveSubModeErase ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  填充
                </button>
                <button
                  type="button"
                  onClick={() => onSubModeEraseChange?.(true)}
                  className={`h-8 coarse:h-9 rounded-lg px-2 transition ${
                    effectiveSubModeErase ? 'bg-red-500/90 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  擦除
                </button>
              </div>
            )}

            {/* 擦除全部类别开关（多类别任务） */}
            {showEraseAllControl && (
              <button
                type="button"
                title="擦除全部类别 (A)：开启后一次擦除所有血管/FAZ 类别"
                onClick={onToggleEraseAll}
                className={`inline-flex h-9 coarse:h-10 shrink-0 items-center gap-1 rounded-xl px-2 text-xs font-medium transition ${
                  eraseAll
                    ? 'bg-amber-500/90 text-slate-950'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">全部类</span>
              </button>
            )}

            {/* 多类别画笔选择器 */}
            {multiClass && (
              <button
                type="button"
                title="切换画笔类别（数字键 1-5）"
                onClick={() => setPop(prev => (prev === 'class' ? null : 'class'))}
                className={`inline-flex h-9 coarse:h-10 shrink-0 items-center gap-1.5 rounded-xl px-2 text-xs font-medium transition ${
                  pop === 'class' ? 'bg-white/15 text-white' : 'text-slate-200 hover:bg-white/10'
                }`}
              >
                <span
                  className="inline-block h-3 w-3 shrink-0 rounded-full border border-white/40"
                  style={{ backgroundColor: activeClassDef?.color ?? 'transparent' }}
                />
                <span className="hidden max-w-[4.5rem] truncate md:inline">{activeClassDef?.name ?? '类别'}</span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              </button>
            )}

            <span className="mx-0.5 h-5 w-px shrink-0 bg-white/15" />
          </>
        )}

        {/* 视图对照工具：隐藏掩膜(V) · 底图切换(O) · 分屏对照 */}
        {onToggleMasksHidden && (
          <button
            type="button"
            title="隐藏/显示全部掩膜对照原图（按住 V 或点击切换）"
            onClick={onToggleMasksHidden}
            className={iconBtn(masksHidden, false, 'amber')}
          >
            {masksHidden ? (
              <EyeOff className="h-4 w-4 coarse:h-5 coarse:w-5" />
            ) : (
              <Eye className="h-4 w-4 coarse:h-5 coarse:w-5" />
            )}
          </button>
        )}

        {baseMode && onToggleBaseMode && (
          <button
            type="button"
            title="切换底图：OCTA 血流 ⇄ OCT 结构 (O)"
            onClick={onToggleBaseMode}
            className={`inline-flex h-9 coarse:h-10 shrink-0 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold tracking-wide transition ${
              baseMode === 'oct'
                ? 'bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-400/40'
                : 'text-slate-300 hover:bg-white/10 hover:text-white'
            }`}
          >
            {baseMode === 'oct' ? 'OCT' : 'OCTA'}
          </button>
        )}

        {showSplitToggle && onToggleSplitView && (
          <button
            type="button"
            title="分屏对照：同时显示 OCTA 与 OCT 结构"
            onClick={onToggleSplitView}
            className={iconBtn(splitView, false)}
          >
            <Columns2 className="h-4 w-4 coarse:h-5 coarse:w-5" />
          </button>
        )}

        {/* 切片步进（faz3d） */}
        {slice && (
          <>
            <span className="mx-0.5 h-5 w-px shrink-0 bg-white/15" />
            <button
              type="button"
              title="上一张切片 (←)"
              disabled={slice.n <= 1}
              onClick={() => slice.onChange(slice.n - 1)}
              className={iconBtn(false, slice.n <= 1)}
            >
              <ChevronLeft className="h-4 w-4 coarse:h-5 coarse:w-5" />
            </button>
            <span className="px-1 text-xs tabular-nums text-slate-300">
              {slice.n}
              <span className="text-slate-500">/{slice.total}</span>
            </span>
            <button
              type="button"
              title="下一张切片 (→)"
              disabled={slice.n >= slice.total}
              onClick={() => slice.onChange(slice.n + 1)}
              className={iconBtn(false, slice.n >= slice.total)}
            >
              <ChevronRight className="h-4 w-4 coarse:h-5 coarse:w-5" />
            </button>
          </>
        )}

        {/* 保存按钮（编辑态） */}
        {editing && onSave && (
          <>
            <span className="mx-0.5 h-5 w-px shrink-0 bg-white/15" />
            <button
              type="button"
              title="保存标注 (Ctrl+S)"
              onClick={onSave}
              disabled={!dirty || saving}
              className={`inline-flex h-9 coarse:h-10 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium transition active:scale-95 disabled:cursor-not-allowed ${
                dirty
                  ? 'bg-blue-600 text-white hover:bg-blue-500'
                  : 'text-slate-400 opacity-60'
              }`}
            >
              {dirty ? <Save className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5 text-emerald-400" />}
              <span className="hidden sm:inline">{saving ? '保存中' : dirty ? '保存' : '已存'}</span>
              {dirty && !saving && <span className="h-1.5 w-1.5 rounded-full bg-amber-300" />}
            </button>
          </>
        )}

        {/* 笔刷大小弹层 */}
        {pop === 'brush' && (
          <div className="absolute bottom-full left-1/2 mb-2.5 w-64 -translate-x-1/2 rounded-xl border border-white/15 bg-slate-900/95 p-3 shadow-2xl backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between text-xs text-slate-300">
              <span>笔刷直径</span>
              <span className="font-mono font-medium tabular-nums text-blue-300">{brushSize} px</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="调小笔刷"
                onClick={() => onBrushSizeChange?.(Math.max(1, brushSize - 1))}
                className="h-8 w-8 rounded-lg bg-white/[0.06] text-slate-200 transition hover:bg-white/15"
              >
                −
              </button>
              <input
                type="range"
                min={1}
                max={60}
                value={brushSize}
                onChange={event => onBrushSizeChange?.(Number(event.target.value))}
                className="h-8 flex-1 cursor-pointer accent-blue-500"
              />
              <button
                type="button"
                aria-label="调大笔刷"
                onClick={() => onBrushSizeChange?.(Math.min(60, brushSize + 1))}
                className="h-8 w-8 rounded-lg bg-white/[0.06] text-slate-200 transition hover:bg-white/15"
              >
                +
              </button>
            </div>
            <div className="mt-2.5 flex items-center justify-between gap-1">
              {BRUSH_PRESETS.map(size => (
                <button
                  key={size}
                  type="button"
                  onClick={() => onBrushSizeChange?.(size)}
                  className={`flex-1 rounded-md py-1 text-[11px] tabular-nums transition ${
                    brushSize === size
                      ? 'bg-blue-600 font-medium text-white'
                      : 'bg-white/[0.05] text-slate-400 hover:bg-white/10 hover:text-slate-200'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 画笔类别弹层 */}
        {pop === 'class' && classes && (
          <div className="absolute bottom-full left-1/2 mb-2.5 w-48 -translate-x-1/2 rounded-xl border border-white/15 bg-slate-900/95 p-1.5 shadow-2xl backdrop-blur-md">
            {classes.map((c, idx) => (
              <button
                key={c.key}
                type="button"
                onClick={() => {
                  onClassChange?.(c.key);
                  setPop(null);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs transition ${
                  c.key === activeClass
                    ? 'bg-blue-600/85 font-medium text-white'
                    : 'text-slate-200 hover:bg-white/10'
                }`}
              >
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
                <span className="flex-1 text-left">{c.name}</span>
                <span className="kbd">{idx + 1}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
