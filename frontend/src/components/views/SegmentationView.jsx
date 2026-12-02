import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Sparkles } from 'lucide-react';
import { saveAnnotation } from '../../api.js';
import useMediaQuery from '../../hooks/useMediaQuery.js';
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

/**
 * 分割类任务工作台视图（vessel / faz）：
 * - 登录用户进入样本自动加载掩膜并直接进入编辑态（零点击开始画）
 * - 默认单画布；按 O 原位切换 OCTA <-> OCT 底图，分屏对照按需开关并记忆
 * - 统一画布底部悬浮工具栏（桌面与 iPad 一致）：画笔 / 橡皮(支持擦除全部类) / 套索 / 油漆桶 / 拖动 / 隐藏掩膜(V)
 * - 合并右侧「类别与图层」检查器，减少重复卡片与鼠标往返
 */
export default function SegmentationView({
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
  const [active, setActive] = useState({}); // 类别 key -> 是否显示（未命中默认开启）
  const [dims, setDims] = useState(null);
  const [mainView, setMainView] = useState(null);
  const [maskToggleHidden, setMaskToggleHidden] = useState(false); // 点击工具栏眼睛切换的隐藏态
  const [showOutline, setShowOutline] = useState(true);

  const editor = useMaskEditor();
  const [editing, setEditing] = useState(false);
  const [initing, setIniting] = useState(false);
  const [paintClass, setPaintClass] = useState(() => task.classes?.[0]?.key ?? null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);

  const wideSplit = useMediaQuery('(min-width: 1024px)');
  const overlayDefs = result?.overlays ?? [];
  const classDefs = useMemo(() => {
    if (task.classes?.length) return task.classes;
    return overlayDefs.map(o => ({ key: o.key, name: o.name, color: o.color }));
  }, [task.classes, overlayDefs]);
  const metrics = result?.metrics ?? [];

  const imgDims = dims ?? { w: 400, h: 400 };
  const tool = prefs.tool;
  const brushSize = prefs.brushSize;
  const opacity = prefs.opacity;
  const eraseAll = prefs.eraseAll;
  const splitView = prefs.splitView;
  const baseMode = prefs.baseMode;
  const subModeErase = prefs.subModeErase;

  // 当前视图是否可编辑：已登录、已加载结果、且未在只读查看他人版本或已保存个人版本时只读看原始 GT
  const canEdit = Boolean(
    user &&
      result &&
      !running &&
      (myVersion ? viewing === user.username : !viewing || viewing === user.username),
  );

  // 保存当前加载版本对应的掩膜到编辑器；仅在 loadVersion / canEdit 变化时运行，保存后的静默刷新不触发
  const initSeqRef = useRef(0);
  const loadedSignatureRef = useRef('');
  const overlayDefsRef = useRef(overlayDefs);
  overlayDefsRef.current = overlayDefs;

  const initEditorFromOverlays = useCallback(async () => {
    const seq = ++initSeqRef.current;
    setEditing(true);
    setIniting(true);
    setSaveError(null);
    editor.reset(imgDims.w, imgDims.h);
    const defs = overlayDefsRef.current;
    const loaded = await Promise.all(
      classDefs.map(async c => {
        const def = defs.find(o => o.key === c.key);
        const mask = await loadMaskFromUrl(def?.mask_url, imgDims.w, imgDims.h);
        return [c.key, mask];
      }),
    );
    if (seq !== initSeqRef.current) return;
    for (const [key, mask] of loaded) {
      editor.setMask(key, mask, { silent: true });
    }
    editor.markClean();
    setPaintClass(prev => (prev && classDefs.some(c => c.key === prev) ? prev : classDefs[0]?.key ?? null));
    setIniting(false);
  }, [classDefs, editor, imgDims.w, imgDims.h]);

  useEffect(() => {
    if (!canEdit) {
      loadedSignatureRef.current = '';
      setEditing(false);
      setIniting(false);
      return;
    }
    const sig = `${loadVersion}:${imgDims.w}x${imgDims.h}`;
    if (loadedSignatureRef.current === sig) return;
    loadedSignatureRef.current = sig;
    initEditorFromOverlays();
  }, [canEdit, loadVersion, imgDims.w, imgDims.h, initEditorFromOverlays]);

  // 切换样本/版本加载后恢复默认可见性
  useEffect(() => {
    setActive({});
    setMaskToggleHidden(false);
  }, [loadVersion]);

  /** 保存全类别掩膜 */
  const handleSave = useCallback(
    async ({ silent = false, skipRefresh = false } = {}) => {
      if (!editing || saving) return false;
      if (!editor.isDirty()) return true;
      setSaving(true);
      setSaveError(null);
      try {
        const masks = {};
        for (const c of classDefs) masks[c.key] = editor.exportMask(c.key);
        await saveAnnotation(sampleId, task.id, { masks });
        editor.markClean();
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
    [editing, saving, editor, classDefs, sampleId, task.id, onSaved, showToast],
  );

  // 注册自动保存句柄 + 上报会话状态给 Task 顶栏
  useEffect(() => {
    sessionRef.current = {
      isDirty: () => editing && editor.isDirty(),
      save: handleSave,
    };
  }, [sessionRef, editing, editor, handleSave]);

  useEffect(() => {
    onSessionState?.({
      dirty: editing && editor.dirty,
      saving,
      editing: editing && !initing,
      error: saveError,
    });
  }, [onSessionState, editing, initing, editor.dirty, saving, saveError]);

  const selectPaintClass = useCallback(key => {
    setPaintClass(key);
    setActive(prev => ({ ...prev, [key]: true }));
  }, []);

  const toggleClassVisible = useCallback(key => {
    setActive(prev => ({ ...prev, [key]: prev[key] === false }));
  }, []);

  const spaceHeld = useSpaceHold(editing && !initing && tool !== 'pan');

  const { peekHide, altHeld } = useAnnotationShortcuts({
    editing: editing && !initing,
    tool,
    onToolChange: next => onPrefsChange({ tool: next }),
    brushSize,
    onBrushSizeChange: next => onPrefsChange({ brushSize: next }),
    classes: classDefs,
    onSelectClass: selectPaintClass,
    onToggleEraseAll: () => onPrefsChange(prev => ({ ...prev, eraseAll: !prev.eraseAll })),
    onToggleBase: () => onPrefsChange(prev => ({ ...prev, baseMode: prev.baseMode === 'oct' ? 'octa' : 'oct' })),
    onUndo: () => editor.undo(),
    onRedo: () => editor.redo(),
    onSave: () => handleSave({ silent: false }),
    enableMaskPeek: true,
  });

  const masksHidden = peekHide || maskToggleHidden;
  const effectiveSubModeErase = altHeld ? !subModeErase : subModeErase;

  // 非编辑态远程掩膜叠加
  const overlays = overlayDefs.map(o => ({
    key: o.key,
    src: o.mask_url,
    color: o.color,
    visible: active[o.key] !== false,
    opacity,
  }));

  // 编辑态工作掩膜（尊重每类的可见性开关）
  const paintEntries = classDefs
    .filter(c => active[c.key] !== false && editor.getMask(c.key))
    .map(c => ({ key: c.key, data: editor.getMask(c.key), color: c.color }));
  const visibleKeys = paintEntries.map(e => e.key);

  const refDef = paintClass ? classDefs.find(c => c.key === paintClass) : null;
  const refData = refDef ? editor.getMask(refDef.key) : null;
  const refEntry = refDef && refData ? { key: refDef.key, data: refData, color: refDef.color } : null;

  const primarySrc = sampleId
    ? `/data/samples/${sampleId}/${baseMode === 'oct' ? 'proj_oct.png' : 'proj_octa.png'}`
    : null;
  const mirrorSrc = sampleId
    ? `/data/samples/${sampleId}/${baseMode === 'oct' ? 'proj_octa.png' : 'proj_oct.png'}`
    : null;

  const showSideBySide = splitView && wideSplit && Boolean(sampleId);

  // 画布右上角轻量状态徽标（绝不遮挡顶部缩放条与底部悬浮工具栏）
  const statusBadges = (
    <>
      {masksHidden && (
        <span className="rounded-full border border-amber-400/40 bg-amber-950/85 px-2.5 py-0.5 text-[11px] font-medium text-amber-200 backdrop-blur-sm">
          已隐藏掩膜 (V)
        </span>
      )}
      {baseMode === 'oct' && (
        <span className="rounded-full border border-cyan-400/40 bg-cyan-950/85 px-2.5 py-0.5 text-[11px] font-medium text-cyan-200 backdrop-blur-sm">
          底图：OCT 结构 (O 切回)
        </span>
      )}
      {editing && !initing && tool === 'eraser' && eraseAll && classDefs.length > 1 && (
        <span className="rounded-full border border-amber-400/40 bg-amber-950/85 px-2.5 py-0.5 text-[11px] font-medium text-amber-200 backdrop-blur-sm">
          橡皮：擦除全部类别 (A)
        </span>
      )}
      {editing && !initing && (tool === 'lasso' || tool === 'bucket') && effectiveSubModeErase && (
        <span className="rounded-full border border-red-400/40 bg-red-950/85 px-2.5 py-0.5 text-[11px] font-medium text-red-200 backdrop-blur-sm">
          {tool === 'lasso' ? '套索擦除' : '油漆桶擦除'}
          {eraseAll && classDefs.length > 1 ? ' · 全部类' : ''}
        </span>
      )}
      {editing && initing && (
        <span className="rounded-full border border-white/15 bg-black/70 px-2.5 py-0.5 text-[11px] text-slate-300 backdrop-blur-sm">
          加载掩膜中…
        </span>
      )}
    </>
  );

  // 类名对应的密度指标（用于在类别行内直接显示）
  const metricByClass = useMemo(() => {
    const map = {};
    for (const m of metrics) {
      if (m.key?.endsWith('_density')) {
        map[m.key.replace('_density', '')] = m;
      }
    }
    return map;
  }, [metrics]);

  const canvas = (
    <div
      className={`relative grid min-h-0 flex-1 gap-2.5 ${
        showSideBySide ? 'grid-cols-2' : 'grid-cols-1'
      }`}
    >
      {/* 主标注画布 */}
      <div className="min-h-0 min-w-0">
        <ImageViewer
          baseSrc={primarySrc}
          overlays={editing ? [] : overlays}
          hideOverlays={masksHidden}
          loading={running}
          paintMode={editing && !initing && tool !== 'pan' && !spaceHeld}
          persistKey={task ? `${task.id}-${sampleId}` : undefined}
          onViewChange={setMainView}
          toolbarInset
          statusBadges={statusBadges}
          stageExtra={
            editing && (
              <PaintLayer
                dims={imgDims}
                entries={paintEntries}
                version={editor.version}
                opacity={opacity}
                hideMasks={masksHidden}
                editing={!initing && !spaceHeld}
                tool={tool}
                brushSize={brushSize}
                activeKey={paintClass}
                allKeys={visibleKeys.length ? visibleKeys : classDefs.map(c => c.key)}
                eraseAll={eraseAll}
                subModeErase={effectiveSubModeErase}
                editor={editor}
                showOutline={showOutline}
                cursorColor={classDefs.find(c => c.key === paintClass)?.color}
              />
            )
          }
          emptyText={sampleId ? '影像加载失败或后端未就绪' : '暂无样本'}
          onBaseLoad={setDims}
        />
      </div>

      {/* 按需开启的分屏对照面板（镜像主视图缩放平移） */}
      {showSideBySide && mainView && (
        <div className="min-h-0 min-w-0">
          <ImageViewer
            baseSrc={mirrorSrc}
            overlays={editing ? [] : overlays}
            hideOverlays={masksHidden}
            mirror
            viewOverride={mainView}
            statusBadges={
              <span className="rounded-full border border-white/15 bg-black/70 px-2.5 py-0.5 text-[11px] text-slate-300 backdrop-blur-sm">
                {baseMode === 'oct' ? 'OCTA 血流对照' : 'OCT 结构对照'}
              </span>
            }
            stageExtra={
              editing &&
              refEntry && (
                <PaintLayer
                  dims={imgDims}
                  entries={[refEntry]}
                  version={editor.version}
                  opacity={opacity}
                  hideMasks={masksHidden}
                  editing={false}
                  tool="pan"
                  brushSize={brushSize}
                  activeKey={refEntry.key}
                  showOutline={showOutline}
                />
              )
            }
          />
        </div>
      )}

      {/* 桌面与 iPad 统一的底部悬浮工具栏 */}
      <CanvasToolbar
        visible={Boolean(sampleId && !running)}
        editing={editing && !initing}
        tool={tool}
        onToolChange={next => onPrefsChange({ tool: next })}
        brushSize={brushSize}
        onBrushSizeChange={next => onPrefsChange({ brushSize: next })}
        eraseAll={eraseAll}
        onToggleEraseAll={() => onPrefsChange(prev => ({ ...prev, eraseAll: !prev.eraseAll }))}
        subModeErase={subModeErase}
        effectiveSubModeErase={effectiveSubModeErase}
        onSubModeEraseChange={next => onPrefsChange({ subModeErase: next })}
        canUndo={editor.canUndo}
        canRedo={editor.canRedo}
        onUndo={() => editor.undo()}
        onRedo={() => editor.redo()}
        classes={classDefs.length > 1 ? classDefs : null}
        activeClass={paintClass}
        onClassChange={selectPaintClass}
        masksHidden={masksHidden}
        onToggleMasksHidden={() => setMaskToggleHidden(prev => !prev)}
        baseMode={baseMode}
        onToggleBaseMode={() =>
          onPrefsChange(prev => ({ ...prev, baseMode: prev.baseMode === 'oct' ? 'octa' : 'oct' }))
        }
        splitView={splitView}
        onToggleSplitView={() => onPrefsChange(prev => ({ ...prev, splitView: !prev.splitView }))}
        showSplitToggle={wideSplit}
        dirty={editor.dirty}
        saving={saving}
        onSave={() => handleSave({ silent: false })}
      />
    </div>
  );

  const inspector = (
    <>
      {/* 合并后的「类别与图层」卡片：点击切换画笔类别，右侧小眼睛独立切换可见性 */}
      {classDefs.length > 0 && (
        <div className="ws-card space-y-3 p-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-300">
              {classDefs.length > 1 ? '画笔类别与图层' : '掩膜图层'}
            </h3>
            <button
              type="button"
              onClick={() => setMaskToggleHidden(prev => !prev)}
              title="按住 V 也可临时隐藏全部掩膜"
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition ${
                masksHidden
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'text-slate-400 hover:bg-white/[0.06] hover:text-slate-200'
              }`}
            >
              {masksHidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              {masksHidden ? '已隐藏' : '原图(V)'}
            </button>
          </div>

          <div className="space-y-1">
            {classDefs.map((c, idx) => {
              const isVisible = active[c.key] !== false;
              const isSelected = editing && paintClass === c.key;
              const density = metricByClass[c.key];
              return (
                <div
                  key={c.key}
                  className={`flex items-center gap-1 rounded-lg p-1 transition ${
                    isSelected
                      ? 'bg-blue-500/20 ring-1 ring-blue-500/45'
                      : 'hover:bg-white/[0.05]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => (editing ? selectPaintClass(c.key) : toggleClassVisible(c.key))}
                    className="flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1 text-left text-xs"
                  >
                    {classDefs.length > 1 && <span className="kbd shrink-0">{idx + 1}</span>}
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-white/25"
                      style={{ backgroundColor: c.color, opacity: isVisible ? 1 : 0.25 }}
                    />
                    <span
                      className={`truncate font-medium ${
                        isSelected
                          ? 'text-blue-200'
                          : isVisible
                            ? 'text-slate-200'
                            : 'text-slate-500 line-through'
                      }`}
                    >
                      {c.name}
                    </span>
                    {density && density.value != null && (
                      <span className="ml-auto shrink-0 text-[10px] tabular-nums text-slate-500">
                        {density.value}%
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleClassVisible(c.key)}
                    title={isVisible ? `隐藏 ${c.name}` : `显示 ${c.name}`}
                    className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
                      isVisible
                        ? 'text-slate-400 hover:bg-white/10 hover:text-white'
                        : 'text-slate-600 hover:bg-white/10 hover:text-slate-300'
                    }`}
                  >
                    {isVisible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="space-y-2.5 border-t border-white/[0.08] pt-3">
            <Slider
              label={editing ? '掩膜不透明度' : '叠加不透明度'}
              min={0}
              max={100}
              value={Math.round(opacity * 100)}
              onChange={value => onPrefsChange({ opacity: value / 100 })}
              format={value => `${value}%`}
              dark
            />

            {editing && (
              <label className="flex cursor-pointer items-center justify-between text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-slate-500" />
                  当前类别边界高亮描边
                </span>
                <input
                  type="checkbox"
                  checked={showOutline}
                  onChange={event => setShowOutline(event.target.checked)}
                  className="h-3.5 w-3.5 cursor-pointer accent-blue-500"
                />
              </label>
            )}
          </div>
        </div>
      )}

      {/* 标注版本与模型 */}
      <VersionPanel
        user={user}
        editing={editing && !initing}
        dirty={editor.dirty}
        saving={saving}
        myVersion={myVersion}
        viewing={viewing ?? ''}
        annotators={annotators}
        onViewChange={onViewChange}
        onDiscard={() => {
          if (editor.dirty && !window.confirm('确定放弃本次未保存的修改？')) return;
          initEditorFromOverlays();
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

      {/* 量化指标 */}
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

      {/* 紧凑样本信息 */}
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
