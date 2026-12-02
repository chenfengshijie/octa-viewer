import { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { fetchVolumeSlice, saveAnnotation } from '../../api.js';
import ClassChips from '../ClassChips.jsx';
import ImageViewer from '../ImageViewer.jsx';
import MetricCard from '../MetricCard.jsx';
import SampleInfoCard from '../SampleInfoCard.jsx';
import Slider from '../Slider.jsx';
import WorkspaceSplit from '../WorkspaceSplit.jsx';
import CanvasToolbar from '../annotation/CanvasToolbar.jsx';
import PaintLayer from '../annotation/PaintLayer.jsx';
import VersionPanel from '../annotation/VersionPanel.jsx';
import useAnnotationShortcuts from '../annotation/useAnnotationShortcuts.js';
import { loadMaskFromUrl, useMaskEditor } from '../annotation/useMaskEditor.js';
import useSpaceHold from '../annotation/useSpaceHold.js';

const PLAY_INTERVAL_MS = 150;
const LABEL_COLOR = '#22d3ee';

/**
 * FAZ 三维体数据工作台视图：
 * - 迁移至铺满视口的深色工作台，共享自动加载、登录即编辑、切换自动保存、套索/油漆桶/V 隐藏掩膜
 * - 支持 ← / → 快捷键逐层切换切片，右侧 enface 小地图拖动直达任意切片
 */
export default function Faz3dView({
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
  user,
  viewing,
  annotators,
  myVersion,
  onViewChange,
  onSaved,
  onDeleteVersion,
  onOpenAuth,
  prefs,
  onPrefsChange,
  sessionRef,
  onSessionState,
  inspectorOpen,
  onCloseInspector,
  showToast,
}) {
  const nSlices = result?.extra?.volume?.n_slices ?? 400;
  const [n, setN] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [slice, setSlice] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [showLabel, setShowLabel] = useState(true);
  const [maskToggleHidden, setMaskToggleHidden] = useState(false);
  const [dims, setDims] = useState(null);
  const cacheRef = useRef(new Map());
  const imgDims = dims ?? { w: 400, h: 640 };

  const editor = useMaskEditor();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [touchedCount, setTouchedCount] = useState(0);
  const touchedRef = useRef(new Set());

  const tool = prefs.tool;
  const brushSize = prefs.brushSize;
  const opacity = prefs.opacity;
  const subModeErase = prefs.subModeErase;

  const canEdit = Boolean(
    user &&
      result &&
      !running &&
      (myVersion ? viewing === user.username : !viewing || viewing === user.username),
  );

  // 版本切换 / 完整重新加载时清空切片缓存并重置编辑态
  const loadedSigRef = useRef('');
  useEffect(() => {
    cacheRef.current.clear();
    setSlice(null);
    setLoadFailed(false);
  }, [sampleId, viewing, loadVersion]);

  useEffect(() => {
    if (!canEdit) {
      loadedSigRef.current = '';
      setEditing(false);
      return;
    }
    const sig = `${loadVersion}:${imgDims.w}x${imgDims.h}`;
    if (loadedSigRef.current === sig) return;
    loadedSigRef.current = sig;
    setSaveError(null);
    touchedRef.current.clear();
    setTouchedCount(0);
    editor.reset(imgDims.w, imgDims.h);
    setEditing(true);
  }, [canEdit, loadVersion, imgDims.w, imgDims.h, editor]);

  // 播放循环
  useEffect(() => {
    if (!playing) return undefined;
    const timer = setInterval(() => setN(prev => (prev >= nSlices ? 1 : prev + 1)), PLAY_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [playing, nSlices]);

  // 拉取当前切片
  useEffect(() => {
    if (!sampleId) return undefined;
    const cache = cacheRef.current;
    const cached = cache.get(n);
    if (cached) {
      setSlice(cached);
      setLoadFailed(false);
      return undefined;
    }
    let alive = true;
    fetchVolumeSlice(sampleId, n, viewing ?? '')
      .then(data => {
        cache.set(n, data);
        if (alive) {
          setSlice(data);
          setLoadFailed(false);
        }
      })
      .catch(() => {
        if (alive) setLoadFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [sampleId, n, viewing, loadVersion]);

  // 预取相邻切片
  useEffect(() => {
    if (!sampleId) return;
    const next = n >= nSlices ? 1 : n + 1;
    const cache = cacheRef.current;
    if (!cache.has(next)) {
      fetchVolumeSlice(sampleId, next, viewing ?? '')
        .then(data => cache.set(next, data))
        .catch(() => {});
    }
  }, [sampleId, n, nSlices, viewing, loadVersion]);

  const sliceKey = String(n);

  // 编辑态按需加载当前切片掩膜（silent=true，绝不清除其他已编辑切片的 dirty 状态）
  const ensureSliceMask = useCallback(
    k => {
      const key = String(k);
      if (editor.getMask(key)) return;
      const fallbackUrl = sampleId ? `/data/samples/${sampleId}/lab/${String(k).padStart(3, '0')}.png` : null;
      const url = cacheRef.current.get(k)?.label ?? fallbackUrl;
      loadMaskFromUrl(url, imgDims.w, imgDims.h).then(data => {
        if (!editor.getMask(key)) {
          editor.setMask(key, data, { silent: true });
        }
      });
    },
    [editor, sampleId, imgDims.w, imgDims.h],
  );

  useEffect(() => {
    if (editing && slice) ensureSliceMask(n);
  }, [editing, n, slice, ensureSliceMask]);

  const currentMask = editor.getMask(sliceKey);
  const sliceReady = editing && Boolean(currentMask);

  const handleSave = useCallback(
    async ({ silent = false, skipRefresh = false } = {}) => {
      if (!editing || saving) return false;
      if (!editor.isDirty() || touchedRef.current.size === 0) return true;
      setSaving(true);
      setSaveError(null);
      try {
        const slices = {};
        for (const k of touchedRef.current) slices[k] = editor.exportMask(String(k));
        await saveAnnotation(sampleId, 'faz3d', { slices });
        editor.markClean();
        touchedRef.current.clear();
        setTouchedCount(0);
        await onSaved?.({ silent, skipRefresh });
        return true;
      } catch (err) {
        setSaveError(err.message);
        if (!silent) showToast?.(`保存失败：${err.message}`, 'error', 3200);
        return false;
      } finally {
        setSaving(false);
      }
    },
    [editing, saving, editor, sampleId, onSaved, showToast],
  );

  useEffect(() => {
    sessionRef.current = {
      isDirty: () => editing && editor.isDirty() && touchedRef.current.size > 0,
      save: handleSave,
    };
  }, [sessionRef, editing, editor, handleSave]);

  useEffect(() => {
    onSessionState?.({
      dirty: editing && editor.dirty,
      saving,
      editing: sliceReady,
      error: saveError,
    });
  }, [onSessionState, editing, sliceReady, editor.dirty, saving, saveError]);

  const stepSlice = useCallback(
    delta => {
      setPlaying(false);
      setN(prev => Math.min(nSlices, Math.max(1, prev + delta)));
    },
    [nSlices],
  );

  const spaceHeld = useSpaceHold(sliceReady && tool !== 'pan');

  const { peekHide, altHeld } = useAnnotationShortcuts({
    editing: sliceReady,
    tool,
    onToolChange: next => onPrefsChange({ tool: next }),
    brushSize,
    onBrushSizeChange: next => onPrefsChange({ brushSize: next }),
    onUndo: () => editor.undo(),
    onRedo: () => editor.redo(),
    onSave: () => handleSave({ silent: false }),
    onPrevSlice: () => stepSlice(-1),
    onNextSlice: () => stepSlice(1),
    enableMaskPeek: true,
  });

  const masksHidden = peekHide || maskToggleHidden || !showLabel;
  const effectiveSubModeErase = altHeld ? !subModeErase : subModeErase;

  const labelOverlays =
    !editing && slice?.label && result
      ? [{ key: 'label', src: slice.label, color: LABEL_COLOR, visible: showLabel, opacity }]
      : [];

  const paintEntries = currentMask ? [{ key: sliceKey, data: currentMask, color: LABEL_COLOR }] : [];
  const metrics = result?.metrics ?? [];

  const minimapSeek = event => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    setPlaying(false);
    setN(Math.min(nSlices, Math.max(1, Math.round(ratio * nSlices) || 1)));
  };

  // 右下角 enface 切片定位小地图（上移避开底部悬浮工具栏）
  const minimap = sampleId && (
    <div
      data-viewer-hud
      className="absolute bottom-16 right-3 z-10 w-[116px] rounded-lg border border-white/15 bg-black/70 p-1.5 backdrop-blur-sm coarse:bottom-20 coarse:w-36"
      onPointerDown={event => event.stopPropagation()}
    >
      <div
        className="relative cursor-pointer touch-none overflow-hidden rounded-md"
        title="拖动定位切片位置"
        onPointerDown={event => {
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          minimapSeek(event);
        }}
        onPointerMove={event => {
          if (event.buttons & 1) minimapSeek(event);
        }}
      >
        <img
          src={`/data/samples/${sampleId}/proj_octa.png`}
          alt="en-face 投影小地图"
          draggable={false}
          className="block w-full"
        />
        <div
          className="absolute left-0 right-0 h-0.5 -translate-y-1/2 bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.9)] transition-[top] duration-75 ease-linear"
          style={{ top: `${(n / nSlices) * 100}%` }}
        />
      </div>
      <p className="mt-1 text-center text-[10px] tabular-nums text-slate-300">
        切片 {n} / {nSlices}
      </p>
    </div>
  );

  const statusBadges = (
    <>
      <span className="rounded-full border border-white/15 bg-black/70 px-2.5 py-0.5 text-[11px] tabular-nums text-slate-200 backdrop-blur-sm">
        切片 {n}/{nSlices}
        {touchedRef.current.has(n) && <span className="ml-1.5 text-amber-300">· 已改</span>}
      </span>
      {masksHidden && (
        <span className="rounded-full border border-amber-400/40 bg-amber-950/85 px-2.5 py-0.5 text-[11px] font-medium text-amber-200 backdrop-blur-sm">
          已隐藏掩膜 (V)
        </span>
      )}
    </>
  );

  const canvas = (
    <div className="relative min-h-0 flex-1">
      <ImageViewer
        baseSrc={slice?.input ?? null}
        overlays={labelOverlays}
        hideOverlays={masksHidden}
        loading={running}
        paintMode={sliceReady && tool !== 'pan' && !spaceHeld}
        persistKey={task ? `${task.id}-${sampleId}` : undefined}
        toolbarInset
        statusBadges={statusBadges}
        hudExtra={minimap}
        stageExtra={
          editing && (
            <PaintLayer
              dims={imgDims}
              entries={paintEntries}
              version={editor.version}
              opacity={opacity}
              hideMasks={masksHidden}
              editing={sliceReady && !spaceHeld}
              tool={tool}
              brushSize={brushSize}
              activeKey={sliceKey}
              subModeErase={effectiveSubModeErase}
              editor={editor}
              onMutate={() => {
                if (!touchedRef.current.has(n)) {
                  touchedRef.current.add(n);
                  setTouchedCount(touchedRef.current.size);
                }
              }}
              cursorColor={LABEL_COLOR}
              showOutline
            />
          )
        }
        emptyText={!sampleId ? '暂无样本' : loadFailed && !slice ? '切片加载失败或后端未就绪' : '切片加载中…'}
        onBaseLoad={setDims}
      />

      <CanvasToolbar
        visible={Boolean(sampleId && !running)}
        editing={sliceReady}
        tool={tool}
        onToolChange={next => onPrefsChange({ tool: next })}
        brushSize={brushSize}
        onBrushSizeChange={next => onPrefsChange({ brushSize: next })}
        subModeErase={subModeErase}
        effectiveSubModeErase={effectiveSubModeErase}
        onSubModeEraseChange={next => onPrefsChange({ subModeErase: next })}
        canUndo={editor.canUndo}
        canRedo={editor.canRedo}
        onUndo={() => editor.undo()}
        onRedo={() => editor.redo()}
        masksHidden={masksHidden}
        onToggleMasksHidden={() => setMaskToggleHidden(prev => !prev)}
        dirty={editor.dirty}
        saving={saving}
        onSave={() => handleSave({ silent: false })}
        slice={{
          n,
          total: nSlices,
          onChange: value => {
            setPlaying(false);
            setN(value);
          },
        }}
      />
    </div>
  );

  const inspector = (
    <>
      {/* 切片浏览与透明度 */}
      <div className="ws-card space-y-3 p-3.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-300">切片浏览</h3>
          <button
            type="button"
            onClick={() => setPlaying(prev => !prev)}
            disabled={!sampleId}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 text-[11px] font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-40"
          >
            {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            {playing ? '暂停' : '播放'}
          </button>
        </div>

        <Slider
          label="切片序号 (← / →)"
          min={1}
          max={nSlices}
          value={Math.min(n, nSlices)}
          onChange={value => {
            setPlaying(false);
            setN(value);
          }}
          format={value => `${value} / ${nSlices}`}
          dark
        />

        <ClassChips
          classes={[{ key: 'label', name: 'FAZ 3D 掩膜', color: LABEL_COLOR }]}
          active={{ label: showLabel }}
          onToggle={() => setShowLabel(prev => !prev)}
          dark
        />

        <Slider
          label="掩膜不透明度"
          min={0}
          max={100}
          value={Math.round(opacity * 100)}
          onChange={value => onPrefsChange({ opacity: value / 100 })}
          format={value => `${value}%`}
          dark
        />

        {editing && touchedCount > 0 && (
          <p className="rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
            本次已修改 <strong className="tabular-nums">{touchedCount}</strong> 张切片，切换切片不丢失，保存或切样本时一并提交。
          </p>
        )}
      </div>

      <VersionPanel
        user={user}
        editing={sliceReady}
        dirty={editor.dirty}
        saving={saving}
        myVersion={myVersion}
        viewing={viewing ?? ''}
        annotators={annotators}
        onViewChange={onViewChange}
        onDiscard={() => {
          if (editor.dirty && !window.confirm('确定放弃本次全部未保存的切片修改？')) return;
          touchedRef.current.clear();
          setTouchedCount(0);
          editor.reset(imgDims.w, imgDims.h);
          ensureSliceMask(n);
        }}
        onResetToGt={onDeleteVersion}
        onOpenAuth={onOpenAuth}
        models={models}
        model={model}
        onModelChange={onModelChange}
        onReload={onReload}
        running={running}
        result={result}
        error={saveError ?? runError}
        editableTask
      />

      {metrics.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-semibold text-slate-400">量化指标</h3>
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
