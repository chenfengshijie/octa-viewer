import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Home,
  Keyboard,
  Loader2,
  LogIn,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  SearchX,
} from 'lucide-react';
import {
  deleteAnnotation,
  fetchAnnotators,
  fetchModels,
  fetchProgress,
  fetchSamples,
  runInference,
  setSampleDone,
} from '../api.js';
import { useAuth } from '../auth.jsx';
import { TASK_ICONS } from '../components/Layout.jsx';
import SampleSidebar from '../components/SampleSidebar.jsx';
import Toast from '../components/Toast.jsx';
import ShortcutModal from '../components/annotation/ShortcutModal.jsx';
import Faz3dView from '../components/views/Faz3dView.jsx';
import FazView from '../components/views/FazView.jsx';
import LayersView from '../components/views/LayersView.jsx';
import VesselView from '../components/views/VesselView.jsx';

const VIEWS = { vessel: VesselView, faz: FazView, layers: LayersView, faz3d: Faz3dView };
const GROUP_ORDER = ['NORMAL', 'DR', 'CNV', 'OTHERS'];

function readNum(key, fallback, min, max) {
  const raw = localStorage.getItem(key);
  if (raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function readBool(key, fallback) {
  const v = localStorage.getItem(key);
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  return fallback;
}

function isTypingTarget(el) {
  return (
    el instanceof HTMLElement &&
    (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
  );
}

/**
 * 铺满视口的深色标注工作台：
 * - 紧凑顶栏（返回首页 · 任务切换 · 面板开关 · 上/下一张样本 · 保存状态 · 完成并下一张 · 快捷键 · 登录区）
 * - 左侧可折叠样本列表（三态进度 + 筛选）
 * - 中间大画布 + 右侧可折叠检查器（由各任务 View 渲染）
 * - 自动加载推理/标注、切换时自动保存、关页提醒、跨样本记忆工具偏好
 */
export default function Task() {
  const { taskId } = useParams();
  const navigate = useNavigate();
  const { tasks, tasksLoading, tasksError, reloadTasks, openAuth } = useOutletContext();
  const { user, logout } = useAuth();
  const task = tasks.find(t => t.id === taskId);
  const editableTask = Boolean(VIEWS[taskId] && taskId !== 'layers');

  const [samples, setSamples] = useState(null);
  const [models, setModels] = useState(null);
  const [sampleId, setSampleId] = useState('');
  const [model, setModel] = useState('');
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [loadVersion, setLoadVersion] = useState(0); // 仅在完整加载完成时自增，静默保存刷新不自增（保护撤销栈）
  const activeKeyRef = useRef(`${taskId}:${sampleId}`);
  activeKeyRef.current = `${taskId}:${sampleId}`;

  // 标注版本与三态进度
  const [viewAs, setViewAs] = useState(''); // '' = 原始 GT，否则用户名
  const [explicitViewAs, setExplicitViewAs] = useState(null); // null = 自动（优先用户版本），否则显式选择
  const [annotators, setAnnotators] = useState([]);
  const [myVersion, setMyVersion] = useState(false);
  const [progressMap, setProgressMap] = useState({});
  const [markingDone, setMarkingDone] = useState(false);

  // 面板开关（宽屏默认展开，iPad / 手机默认收起让画布铺满）
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    const saved = localStorage.getItem('octa_sample_sidebar');
    if (saved === 'hidden') return false;
    if (saved === 'open') return true;
    return window.matchMedia('(min-width: 1024px)').matches;
  });
  const [inspectorOpen, setInspectorOpen] = useState(() => {
    const saved = localStorage.getItem('octa_inspector_open');
    if (saved === 'hidden') return false;
    if (saved === 'open') return true;
    return window.matchMedia('(min-width: 1280px)').matches;
  });
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // 跨样本持久化的绘制偏好（切换样本不重置笔刷大小 / 不透明度 / 分屏状态）
  const [prefs, setPrefs] = useState(() => ({
    tool: 'brush',
    brushSize: readNum('octa_brush_size', 12, 1, 60),
    opacity: readNum('octa_mask_opacity', 70, 0, 100) / 100,
    eraseAll: readBool('octa_erase_all', false),
    splitView: readBool('octa_split_view', false),
    baseMode: 'octa',
    subModeErase: false,
  }));

  const updatePrefs = useCallback(patch => {
    setPrefs(prev => {
      const next = typeof patch === 'function' ? patch(prev) : { ...prev, ...patch };
      localStorage.setItem('octa_brush_size', String(next.brushSize));
      localStorage.setItem('octa_mask_opacity', String(Math.round(next.opacity * 100)));
      localStorage.setItem('octa_erase_all', next.eraseAll ? '1' : '0');
      localStorage.setItem('octa_split_view', next.splitView ? '1' : '0');
      return next;
    });
  }, []);

  // Toast 提示
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const showToast = useCallback((message, tone = 'info', durationMs = 2200) => {
    clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), message, tone });
    toastTimerRef.current = setTimeout(() => setToast(null), durationMs);
  }, []);
  useEffect(() => () => clearTimeout(toastTimerRef.current), []);

  // 子视图编辑会话状态（用于顶栏状态指示、切换前自动保存、关页拦截）
  const sessionRef = useRef(null); // { isDirty: () => boolean, save: ({silent}) => Promise<boolean> }
  const [sessionState, setSessionState] = useState({
    dirty: false,
    saving: false,
    editing: false,
    error: null,
  });

  // 切换样本/任务时清空子视图旧状态
  useEffect(() => {
    setSessionState({ dirty: false, saving: false, editing: false, error: null });
    sessionRef.current = null;
  }, [taskId, sampleId]);

  // 关页 / 刷新浏览器拦截未保存更改
  useEffect(() => {
    if (!sessionState.dirty) return undefined;
    const onBeforeUnload = event => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [sessionState.dirty]);

  const toggleSidebar = open => {
    setSidebarOpen(open);
    localStorage.setItem('octa_sample_sidebar', open ? 'open' : 'hidden');
  };
  const toggleInspector = open => {
    setInspectorOpen(open);
    localStorage.setItem('octa_inspector_open', open ? 'open' : 'hidden');
  };

  // 拉取样本列表与模型列表（模型按当前任务过滤：faz 等任务不再出现大血管模型）
  useEffect(() => {
    fetchSamples()
      .then(data => setSamples(Array.isArray(data?.samples) ? data.samples : []))
      .catch(() => setSamples([]));
    fetchModels(taskId)
      .then(data => setModels(Array.isArray(data?.models) ? data.models : []))
      .catch(() => setModels([]));
  }, [taskId]);

  // 与左侧样本列表完全一致的排序，保证「上一张 / 下一张」与视觉顺序一致
  const orderedSamples = useMemo(() => {
    if (!samples?.length) return [];
    const sorted = [...samples].sort((a, b) =>
      String(a.id).localeCompare(String(b.id), undefined, { numeric: true }),
    );
    const byKey = new Map();
    for (const s of sorted) {
      const k = s.disease ?? 'OTHERS';
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(s);
    }
    const list = [];
    for (const k of GROUP_ORDER) if (byKey.has(k)) list.push(...byKey.get(k));
    for (const [k, arr] of byKey.entries()) if (!GROUP_ORDER.includes(k)) list.push(...arr);
    return list;
  }, [samples]);

  // 默认选中第一个样本 / 第一个可用模型
  useEffect(() => {
    if (orderedSamples.length && !orderedSamples.some(s => s.id === sampleId)) {
      setSampleId(orderedSamples[0].id);
    }
  }, [orderedSamples, sampleId]);

  useEffect(() => {
    if (models?.length && !models.some(m => m.id === model)) {
      setModel(models.find(m => m.available)?.id ?? '');
    }
  }, [models, model]);

  // 拉取当前任务的标注进度
  useEffect(() => {
    if (!user || !editableTask) {
      setProgressMap({});
      return undefined;
    }
    let alive = true;
    fetchProgress(taskId)
      .then(data => {
        if (alive) setProgressMap(data?.items && typeof data.items === 'object' ? data.items : {});
      })
      .catch(() => {
        if (alive) setProgressMap({});
      });
    return () => {
      alive = false;
    };
  }, [taskId, user, editableTask]);

  // 自动加载：样本 / 任务 / 模型 / 登录态 / 显式版本变化时立即拉取推理结果与标注者列表
  const inferSeqRef = useRef(0);
  useEffect(() => {
    if (!sampleId || !model || !VIEWS[taskId]) return undefined;
    const seq = ++inferSeqRef.current;
    setRunning(true);
    setRunError(null);

    const inferPromise = runInference({
      task_id: taskId,
      sample_id: sampleId,
      model,
      view_as: explicitViewAs, // null 时后端自动优先返回登录用户的版本，否则回退原始 GT
    });
    const annPromise = editableTask
      ? fetchAnnotators(sampleId, taskId).catch(() => ({ annotators: [] }))
      : Promise.resolve({ annotators: [] });

    Promise.all([inferPromise, annPromise])
      .then(([inferData, annData]) => {
        if (seq !== inferSeqRef.current) return;
        const list = Array.isArray(annData?.annotators) ? annData.annotators : [];
        const hasMine = Boolean(user && list.some(a => a.username === user.username));
        setResult(inferData);
        setAnnotators(list);
        setMyVersion(hasMine);
        if (explicitViewAs !== null) {
          setViewAs(explicitViewAs);
        } else {
          setViewAs(inferData?.edited_by ?? '');
        }
        setLoadVersion(v => v + 1);
      })
      .catch(err => {
        if (seq !== inferSeqRef.current) return;
        setRunError(err.message);
      })
      .finally(() => {
        if (seq === inferSeqRef.current) setRunning(false);
      });

    return undefined;
  }, [taskId, sampleId, model, user?.username, explicitViewAs, editableTask, reloadTick]);

  // 登出后强制清除显式版本选择
  useEffect(() => {
    if (!user) setExplicitViewAs(null);
  }, [user]);

  /** 切换样本/任务/版本前自动保存未提交修改；保存失败时阻止切换以防丢数据 */
  const flushSave = useCallback(async () => {
    const h = sessionRef.current;
    if (!h?.isDirty?.()) return true;
    const ok = await h.save({ silent: true, skipRefresh: true });
    if (ok) {
      showToast(`已自动保存 · 样本 ${sampleId}`, 'success', 1800);
      return true;
    }
    showToast('自动保存失败，已取消切换，请检查网络后重试', 'error', 3500);
    return false;
  }, [sampleId, showToast]);

  /** 子视图手动/自动保存成功后：静默刷新指标、标注版本列表与进度（不重挂载视图，保留撤销栈） */
  const handleSaved = useCallback(
    async ({ silent = false, skipRefresh = false } = {}) => {
      const targetSample = sampleId;
      const targetTask = taskId;
      const targetKey = `${targetTask}:${targetSample}`;
      const mine = user?.username ?? '';
      setMyVersion(true);
      setViewAs(mine);
      setProgressMap(prev => ({
        ...prev,
        [targetSample]: { ...(prev[targetSample] ?? {}), edited: true },
      }));
      if (!silent) showToast(`已保存 · 样本 ${targetSample}`, 'success', 1800);
      if (skipRefresh) return;

      // 后台静默更新指标与标注者列表，不触发 loading 骨架屏，不递增 loadVersion
      try {
        const [inferData, annData] = await Promise.all([
          runInference({ task_id: targetTask, sample_id: targetSample, model, view_as: mine }),
          fetchAnnotators(targetSample, targetTask).catch(() => ({ annotators: [] })),
        ]);
        if (activeKeyRef.current === targetKey) {
          setResult(inferData);
          setAnnotators(Array.isArray(annData?.annotators) ? annData.annotators : []);
        }
      } catch {
        /* 后台指标刷新失败不影响已保存的数据 */
      }
    },
    [sampleId, taskId, user?.username, model, showToast],
  );

  /** 切换样本 */
  const handleSampleChange = useCallback(
    async nextId => {
      if (!nextId || nextId === sampleId) return;
      if (!(await flushSave())) return;
      setSampleId(nextId);
      setResult(null);
      setRunError(null);
      setExplicitViewAs(null); // 换样本后恢复自动选我的版本策略
    },
    [sampleId, flushSave],
  );

  /** 切换标注版本 */
  const handleViewChange = useCallback(
    async name => {
      if (name === viewAs && explicitViewAs !== null) return;
      if (!(await flushSave())) return;
      setExplicitViewAs(name);
      setViewAs(name);
    },
    [viewAs, explicitViewAs, flushSave],
  );

  /** 切换任务（顶栏） */
  const handleTaskSwitch = useCallback(
    async nextTaskId => {
      if (!nextTaskId || nextTaskId === taskId) return;
      if (!(await flushSave())) return;
      setResult(null);
      setRunError(null);
      setExplicitViewAs(null);
      navigate(`/task/${nextTaskId}`);
    },
    [taskId, flushSave, navigate],
  );

  /** 返回首页 */
  const handleGoHome = useCallback(async () => {
    if (!(await flushSave())) return;
    navigate('/');
  }, [flushSave, navigate]);

  /** 退出登录前先保存 */
  const handleLogout = useCallback(async () => {
    if (!(await flushSave())) return;
    logout();
    showToast('已退出登录', 'info');
  }, [flushSave, logout, showToast]);

  /** 删除我的版本（恢复原始 GT） */
  const handleDeleteVersion = useCallback(async () => {
    if (!window.confirm('确定删除我的标注版本？此后将恢复原始 GT（可重新标注）。')) return;
    try {
      await deleteAnnotation(sampleId, taskId);
      setMyVersion(false);
      setExplicitViewAs('');
      setViewAs('');
      setProgressMap(prev => {
        const cur = prev[sampleId];
        if (!cur) return prev;
        return { ...prev, [sampleId]: { ...cur, edited: false } };
      });
      setReloadTick(t => t + 1);
      showToast('已恢复原始 GT', 'info');
    } catch (err) {
      showToast(err.message, 'error', 3200);
    }
  }, [sampleId, taskId, showToast]);

  const currentIdx = useMemo(
    () => orderedSamples.findIndex(s => s.id === sampleId),
    [orderedSamples, sampleId],
  );
  const prevSample = currentIdx > 0 ? orderedSamples[currentIdx - 1] : null;
  const nextSample = currentIdx >= 0 && currentIdx + 1 < orderedSamples.length ? orderedSamples[currentIdx + 1] : null;
  const currentDone = Boolean(progressMap[sampleId]?.done);

  /** 寻找下一个未完成样本（从当前位置向后循环查找） */
  const findNextUndone = useCallback(
    (excludeId, nextMap) => {
      const len = orderedSamples.length;
      if (len <= 1) return null;
      const start = Math.max(0, currentIdx);
      for (let step = 1; step < len; step++) {
        const candidate = orderedSamples[(start + step) % len];
        if (candidate.id !== excludeId && !nextMap[candidate.id]?.done) {
          return candidate;
        }
      }
      return null;
    },
    [orderedSamples, currentIdx],
  );

  /** 完成当前样本并跳至下一张未完成样本（Ctrl+Enter） */
  const handleCompleteAndNext = useCallback(async () => {
    if (!user || !editableTask || !sampleId || markingDone) return;
    setMarkingDone(true);
    try {
      if (!(await flushSave())) return;
      if (!currentDone) {
        await setSampleDone(taskId, sampleId, true);
      }
      const nextMap = {
        ...progressMap,
        [sampleId]: { ...(progressMap[sampleId] ?? {}), done: true },
      };
      setProgressMap(nextMap);

      const nextUndone = findNextUndone(sampleId, nextMap);
      if (nextUndone) {
        setSampleId(nextUndone.id);
        setResult(null);
        setRunError(null);
        setExplicitViewAs(null);
        showToast(`已完成 ${sampleId} → 下一张 ${nextUndone.id}`, 'success', 2200);
      } else {
        showToast(`全部 ${orderedSamples.length} 个样本均已完成！`, 'success', 3000);
      }
    } catch (err) {
      showToast(err.message || '标记完成失败', 'error', 3200);
    } finally {
      setMarkingDone(false);
    }
  }, [user, editableTask, sampleId, markingDone, flushSave, currentDone, taskId, progressMap, findNextUndone, orderedSamples.length, showToast]);

  /** 切换当前样本的完成标记（用于取消误标） */
  const handleToggleDone = useCallback(async () => {
    if (!user || !editableTask || !sampleId || markingDone) return;
    setMarkingDone(true);
    try {
      const targetDone = !currentDone;
      if (targetDone && !(await flushSave())) return;
      await setSampleDone(taskId, sampleId, targetDone);
      setProgressMap(prev => ({
        ...prev,
        [sampleId]: { ...(prev[sampleId] ?? {}), done: targetDone },
      }));
      showToast(targetDone ? `已标记 ${sampleId} 为完成` : `已取消 ${sampleId} 的完成标记`, 'info');
    } catch (err) {
      showToast(err.message || '更新进度失败', 'error', 3200);
    } finally {
      setMarkingDone(false);
    }
  }, [user, editableTask, sampleId, markingDone, currentDone, flushSave, taskId, showToast]);

  // 工作台级快捷键：Shift+←/→ 切样本、Ctrl+Enter 完成并下一张、? 快捷键面板
  useEffect(() => {
    const onKey = event => {
      if (isTypingTarget(event.target)) return;
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        if (user && editableTask && sampleId) {
          event.preventDefault();
          handleCompleteAndNext();
        }
        return;
      }
      if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.code === 'ArrowLeft' && prevSample) {
          event.preventDefault();
          handleSampleChange(prevSample.id);
          return;
        }
        if (event.code === 'ArrowRight' && nextSample) {
          event.preventDefault();
          handleSampleChange(nextSample.id);
          return;
        }
        if (event.key === '?' || event.code === 'Slash') {
          event.preventDefault();
          setShortcutsOpen(prev => !prev);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [user, editableTask, sampleId, prevSample, nextSample, handleSampleChange, handleCompleteAndNext]);

  const View = VIEWS[taskId];
  const sample = orderedSamples.find(s => s.id === sampleId) ?? null;

  // 顶栏保存状态徽章
  const statusPill = (() => {
    if (!editableTask) return null;
    if (!user) {
      return (
        <button
          type="button"
          onClick={() => openAuth('login')}
          className="hidden items-center gap-1 rounded-full border border-blue-500/30 bg-blue-500/15 px-2.5 py-0.5 text-[11px] font-medium text-blue-300 transition hover:bg-blue-500/25 sm:inline-flex"
        >
          只读 · 点击登录开始标注
        </button>
      );
    }
    if (sessionState.saving) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/15 px-2 py-0.5 text-[11px] text-blue-300">
          <Loader2 className="h-3 w-3 animate-spin" /> 保存中
        </span>
      );
    }
    if (sessionState.error) {
      return (
        <button
          type="button"
          onClick={() => sessionRef.current?.save?.({ silent: false })}
          className="inline-flex items-center gap-1 rounded-full bg-red-500/20 px-2 py-0.5 text-[11px] font-medium text-red-300 hover:bg-red-500/30"
          title={sessionState.error}
        >
          <AlertCircle className="h-3 w-3" /> 保存失败·重试
        </button>
      );
    }
    if (sessionState.dirty) {
      return (
        <button
          type="button"
          onClick={() => sessionRef.current?.save?.({ silent: false })}
          title="点击立即保存 (Ctrl+S)"
          className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300 transition hover:bg-amber-500/25"
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
          未保存
        </button>
      );
    }
    if (sessionState.editing) {
      return (
        <span className="hidden items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-400/90 md:inline-flex">
          <Check className="h-3 w-3" /> 已保存
        </span>
      );
    }
    if (viewAs && viewAs !== user.username) {
      return (
        <span className="hidden rounded-full bg-white/[0.08] px-2 py-0.5 text-[11px] text-slate-300 sm:inline-flex">
          查看 {viewAs}（只读）
        </span>
      );
    }
    return null;
  })();

  if (tasksLoading && !task) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
      </div>
    );
  }

  if (!task) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="ws-card flex max-w-md flex-col items-center gap-3 px-8 py-10 text-center">
          <SearchX className="h-8 w-8 text-slate-500" />
          <h2 className="text-base font-semibold text-slate-200">
            {tasksError ? '任务列表加载失败' : '未找到该任务'}
          </h2>
          <p className="text-xs text-slate-400">
            {tasksError ?? `任务 “${taskId}” 不在当前任务列表中。`}
          </p>
          {tasksError ? (
            <button type="button" onClick={reloadTasks} className="btn-primary mt-1 text-xs">
              <RefreshCw className="h-3.5 w-3.5" /> 重试
            </button>
          ) : (
            <Link to="/" className="btn-primary mt-1 text-xs">
              返回首页
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0b0f17] text-slate-100">
      {/* 紧凑工作台顶栏 (48px) */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-slate-900/95 px-2.5 sm:px-3">
        {/* 左：返回首页 + 任务切换 + 样本侧栏开关 */}
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleGoHome}
            title="返回首页"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <Home className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => toggleSidebar(!sidebarOpen)}
            title={sidebarOpen ? '收起样本列表' : '展开样本列表'}
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
              sidebarOpen
                ? 'bg-white/[0.08] text-slate-200 hover:bg-white/15'
                : 'text-slate-400 hover:bg-white/10 hover:text-white'
            }`}
          >
            {sidebarOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
          </button>

          <span className="hidden h-4 w-px bg-white/10 sm:block" />

          {/* 桌面任务快切 pills */}
          <nav className="hidden items-center gap-0.5 rounded-lg bg-slate-950/70 p-0.5 lg:flex">
            {tasks.map(t => {
              const Icon = TASK_ICONS[t.id] ?? Activity;
              const active = t.id === taskId;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => handleTaskSwitch(t.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    active ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{t.name}</span>
                </button>
              );
            })}
          </nav>

          {/* 窄屏任务下拉 */}
          <select
            aria-label="切换任务"
            value={taskId}
            onChange={event => handleTaskSwitch(event.target.value)}
            className="ws-select !w-auto max-w-[8.5rem] lg:hidden"
          >
            {tasks.map(t => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>

        {/* 中：样本切换（上一张 / 当前样本 / 下一张）+ 保存状态 */}
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="flex items-center rounded-lg border border-white/10 bg-slate-950/60 p-0.5">
            <button
              type="button"
              disabled={!prevSample}
              onClick={() => prevSample && handleSampleChange(prevSample.id)}
              title="上一张样本 (Shift+←)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-300 transition hover:bg-white/10 hover:text-white disabled:opacity-30"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => toggleSidebar(!sidebarOpen)}
              title="点击展开/收起样本列表"
              className="flex items-center gap-1.5 px-2 text-xs font-semibold tabular-nums text-slate-100 hover:text-blue-300"
            >
              <span>{sample?.id ?? '—'}</span>
              {sample?.disease && (
                <span className="hidden rounded bg-white/[0.08] px-1.5 py-0.5 text-[10px] font-medium text-slate-300 sm:inline">
                  {sample.disease}
                </span>
              )}
              {orderedSamples.length > 0 && currentIdx >= 0 && (
                <span className="hidden text-[10px] font-normal text-slate-500 md:inline">
                  {currentIdx + 1}/{orderedSamples.length}
                </span>
              )}
            </button>
            <button
              type="button"
              disabled={!nextSample}
              onClick={() => nextSample && handleSampleChange(nextSample.id)}
              title="下一张样本 (Shift+→)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-300 transition hover:bg-white/10 hover:text-white disabled:opacity-30"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {statusPill}
        </div>

        {/* 右：完成并下一张 + 快捷键 + 右面板开关 + 用户 */}
        <div className="flex shrink-0 items-center gap-1.5">
          {editableTask && user && sampleId && (
            currentDone ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={markingDone}
                  onClick={handleToggleDone}
                  title="点击取消完成标记"
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">已完成</span>
                </button>
                <button
                  type="button"
                  disabled={markingDone}
                  onClick={handleCompleteAndNext}
                  title="跳至下一张未完成样本 (Ctrl+Enter)"
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-2.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-50"
                >
                  <span className="hidden md:inline">下一张未完成</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={markingDone}
                onClick={handleCompleteAndNext}
                title="保存并标记已完成，跳至下一张未完成样本 (Ctrl+Enter)"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 text-xs font-medium text-white shadow-sm transition hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-50"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">完成并下一张</span>
              </button>
            )
          )}

          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            title="快捷键速查 (?)"
            className="hidden h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/10 hover:text-white sm:inline-flex"
          >
            <Keyboard className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => toggleInspector(!inspectorOpen)}
            title={inspectorOpen ? '收起右侧面板' : '展开右侧面板'}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition ${
              inspectorOpen
                ? 'bg-white/[0.08] text-slate-200 hover:bg-white/15'
                : 'text-slate-400 hover:bg-white/10 hover:text-white'
            }`}
          >
            {inspectorOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
          </button>

          <span className="hidden h-4 w-px bg-white/10 sm:block" />

          {user ? (
            <div className="flex items-center gap-1">
              <span
                title={`已登录：${user.username}`}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white"
              >
                {user.username.slice(0, 1).toUpperCase()}
              </span>
              <button
                type="button"
                onClick={handleLogout}
                title={`退出登录 (${user.username})`}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/10 hover:text-white"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => openAuth('login')}
              className="btn-primary h-8 !px-2.5 text-xs"
            >
              <LogIn className="h-3.5 w-3.5" /> 登录
            </button>
          )}
        </div>
      </header>

      {/* 空样本警告条 */}
      {samples && samples.length === 0 && (
        <div className="flex shrink-0 items-center justify-center gap-2 border-b border-amber-500/20 bg-amber-950/50 px-4 py-2 text-xs text-amber-300">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          暂无样本 — 后端服务可能尚未就绪，请稍后再试。
        </div>
      )}

      {/* 工作台主体：左样本列表 + 右（中画布 + 右检查器） */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* ≥lg 桌面固定左侧样本列表 */}
        {sidebarOpen && (
          <aside className="hidden h-full w-56 shrink-0 border-r border-white/[0.08] lg:block">
            <SampleSidebar
              samples={orderedSamples}
              value={sampleId}
              onChange={handleSampleChange}
              onCollapse={() => toggleSidebar(false)}
              progress={progressMap}
              showProgress={Boolean(user && editableTask)}
              dirtySampleId={sessionState.dirty ? sampleId : null}
            />
          </aside>
        )}

        {/* <lg 平板 / 手机抽屉式样本列表 */}
        {sidebarOpen && (
          <div className="fixed inset-0 z-40 lg:hidden">
            <div
              className="absolute inset-0 bg-black/55 backdrop-blur-[1px]"
              onClick={() => toggleSidebar(false)}
              aria-hidden="true"
            />
            <div className="absolute inset-y-0 left-0 w-64 max-w-[85vw] border-r border-white/10 shadow-2xl">
              <SampleSidebar
                samples={orderedSamples}
                value={sampleId}
                onChange={id => {
                  handleSampleChange(id);
                  toggleSidebar(false);
                }}
                onCollapse={() => toggleSidebar(false)}
                progress={progressMap}
                showProgress={Boolean(user && editableTask)}
                dirtySampleId={sessionState.dirty ? sampleId : null}
              />
            </div>
          </div>
        )}

        {/* 任务主视图（仅按 taskId + sampleId 作为 key，保存不重挂载、不丢撤销栈） */}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {View ? (
            <View
              key={`${taskId}-${sampleId}`}
              task={task}
              sampleId={sampleId}
              sample={sample}
              result={result}
              running={running}
              loadVersion={loadVersion}
              runError={runError}
              models={models ?? []}
              model={model}
              onModelChange={setModel}
              onReload={() => setReloadTick(t => t + 1)}
              user={user}
              viewing={viewAs}
              annotators={annotators}
              myVersion={myVersion}
              onViewChange={handleViewChange}
              onSaved={handleSaved}
              onDeleteVersion={handleDeleteVersion}
              onOpenAuth={openAuth}
              prefs={prefs}
              onPrefsChange={updatePrefs}
              sessionRef={sessionRef}
              onSessionState={setSessionState}
              inspectorOpen={inspectorOpen}
              onCloseInspector={() => toggleInspector(false)}
              showToast={showToast}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-slate-500">
              该任务的展示视图暂未实现。
            </div>
          )}
        </div>
      </div>

      <Toast toast={toast} />
      <ShortcutModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
