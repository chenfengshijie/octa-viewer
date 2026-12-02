import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, Circle, PanelLeftClose, Search } from 'lucide-react';

/** 病变类型分组顺序（OCTA-500 标签体系），未知类型排在最后 */
const GROUP_ORDER = ['NORMAL', 'DR', 'CNV', 'OTHERS'];
const GROUP_LABELS = { NORMAL: '正常', DR: 'DR', CNV: 'CNV', OTHERS: '其他' };

const FILTERS = [
  ['all', '全部'],
  ['todo', '未完成'],
  ['done', '已完成'],
];

/**
 * 工作台左侧样本浏览器（深色主题）：
 * - 三态进度条与状态点（未开始 / 已修改 / 已完成）
 * - 全部 / 未完成 / 已完成 筛选
 * - 按病变类型分组折叠 + 搜索过滤
 *
 * @param {{
 *   samples: Array<{id: string, disease: string, sex: string, eye: string, age: number}>,
 *   value: string,
 *   onChange: (id: string) => void,
 *   onCollapse: () => void,
 *   progress?: Record<string, {edited?: boolean, done?: boolean}>,
 *   showProgress?: boolean,
 *   dirtySampleId?: string|null,
 * }} props
 */
export default function SampleSidebar({
  samples,
  value,
  onChange,
  onCollapse,
  progress = {},
  showProgress = false,
  dirtySampleId = null,
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all'); // 'all' | 'todo' | 'done'
  const [folded, setFolded] = useState({});

  const stats = useMemo(() => {
    let done = 0;
    let edited = 0;
    for (const s of samples) {
      const st = progress[s.id];
      if (st?.done) done++;
      else if (st?.edited) edited++;
    }
    return { total: samples.length, done, edited, remaining: samples.length - done };
  }, [samples, progress]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = samples.filter(s => {
      if (showProgress) {
        const isDone = Boolean(progress[s.id]?.done);
        if (filter === 'todo' && isDone) return false;
        if (filter === 'done' && !isDone) return false;
      }
      if (!q) return true;
      return (
        String(s.id).toLowerCase().includes(q) ||
        String(s.disease ?? '').toLowerCase().includes(q) ||
        String(GROUP_LABELS[s.disease] ?? '').toLowerCase().includes(q)
      );
    });
    const sorted = [...filtered].sort((a, b) =>
      String(a.id).localeCompare(String(b.id), undefined, { numeric: true }),
    );
    const byKey = new Map();
    for (const sample of sorted) {
      const key = sample.disease ?? 'OTHERS';
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(sample);
    }
    const ordered = [
      ...GROUP_ORDER.filter(key => byKey.has(key)).map(key => [key, byKey.get(key)]),
      ...[...byKey.keys()].filter(key => !GROUP_ORDER.includes(key)).map(key => [key, byKey.get(key)]),
    ];
    return ordered.map(([disease, list]) => ({ disease, list }));
  }, [samples, query, filter, progress, showProgress]);

  const pct = stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;

  return (
    <div className="flex h-full flex-col bg-slate-900/95 text-slate-200">
      {/* 头部：标题 + 总数 + 收起 */}
      <div className="flex items-center justify-between border-b border-white/[0.08] px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <h3 className="text-xs font-semibold tracking-wide text-slate-200">样本列表</h3>
          <span className="rounded bg-white/[0.07] px-1.5 py-0.5 text-[10px] tabular-nums text-slate-400">
            {samples.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onCollapse}
          title="收起样本列表"
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>

      {/* 标注进度条 + 状态筛选（登录后可编辑任务展示） */}
      {showProgress && samples.length > 0 && (
        <div className="space-y-2 border-b border-white/[0.08] px-3 py-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-400">
              已完成{' '}
              <strong className="font-semibold tabular-nums text-emerald-400">
                {stats.done}/{stats.total}
              </strong>
            </span>
            {stats.edited > 0 ? (
              <span className="tabular-nums text-amber-400/90">进行中 {stats.edited}</span>
            ) : (
              <span className="tabular-nums text-slate-500">{pct}%</span>
            )}
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div className="flex h-full">
              <div
                className="bg-emerald-500 transition-all duration-300"
                style={{ width: `${(stats.done / stats.total) * 100}%` }}
              />
              <div
                className="bg-amber-400/80 transition-all duration-300"
                style={{ width: `${(stats.edited / stats.total) * 100}%` }}
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-950/60 p-0.5 text-[11px]">
            {FILTERS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-md py-1 font-medium transition ${
                  filter === key
                    ? 'bg-slate-800 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
                {key === 'todo' && stats.remaining > 0 ? ` ${stats.remaining}` : ''}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 搜索框 */}
      <div className="px-3 pt-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="搜索编号 / 分型…"
            className="w-full rounded-lg border border-white/10 bg-slate-950/70 py-1.5 pl-8 pr-2 text-xs text-slate-200 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
          />
        </div>
      </div>

      {/* 分组列表 */}
      <div className="ws-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 py-2.5">
        {samples.length === 0 ? (
          <p className="px-1 py-8 text-center text-xs text-slate-500">暂无样本</p>
        ) : groups.length === 0 ? (
          <div className="px-2 py-8 text-center text-xs text-slate-500">
            <p>{filter === 'todo' ? '所有样本均已完成' : '无匹配样本'}</p>
            {filter !== 'all' && (
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="mt-2 text-blue-400 hover:underline"
              >
                查看全部
              </button>
            )}
          </div>
        ) : (
          groups.map(({ disease, list }) => {
            const open = !folded[disease];
            return (
              <div key={disease}>
                <button
                  type="button"
                  onClick={() => setFolded(prev => ({ ...prev, [disease]: !prev[disease] }))}
                  className="flex w-full items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-semibold text-slate-400 transition hover:bg-white/[0.05] hover:text-slate-200"
                >
                  {open ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{disease}</span>
                  {GROUP_LABELS[disease] && (
                    <span className="text-[10px] font-normal text-slate-500">{GROUP_LABELS[disease]}</span>
                  )}
                  <span className="ml-auto text-[10px] font-normal tabular-nums text-slate-500">
                    {list.length}
                  </span>
                </button>
                {open && (
                  <div className="mt-0.5 space-y-0.5">
                    {list.map(sample => {
                      const st = progress[sample.id];
                      const status = st?.done ? 'done' : st?.edited ? 'edited' : 'todo';
                      return (
                        <SampleRow
                          key={sample.id}
                          sample={sample}
                          active={sample.id === value}
                          status={showProgress ? status : null}
                          unsaved={dirtySampleId === sample.id}
                          onClick={() => sample.id !== value && onChange(sample.id)}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* 底部图例 */}
      {showProgress && (
        <div className="flex items-center justify-center gap-3 border-t border-white/[0.06] px-3 py-2 text-[10px] text-slate-500">
          <span className="inline-flex items-center gap-1">
            <Circle className="h-2.5 w-2.5 text-slate-600" /> 未开始
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-amber-400" /> 已修改
          </span>
          <span className="inline-flex items-center gap-1">
            <CheckCircle2 className="h-2.5 w-2.5 text-emerald-400" /> 已完成
          </span>
        </div>
      )}
    </div>
  );
}

/** 单个样本行：状态点 + ID + 基本信息 + 自动滚动到可见区域 */
function SampleRow({ sample, active, status, unsaved, onClick }) {
  const ref = useRef(null);

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      title={`${sample.id} · ${sample.disease} · ${sample.sex} · ${sample.eye} · ${sample.age}岁`}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ${
        active
          ? 'bg-blue-500/20 ring-1 ring-blue-500/45'
          : 'hover:bg-white/[0.05]'
      }`}
    >
      {status && (
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">
          {status === 'done' ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          ) : status === 'edited' ? (
            <span className="h-2 w-2 rounded-full bg-amber-400" />
          ) : (
            <Circle className="h-3 w-3 text-slate-600" />
          )}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-1">
          <p className={`truncate text-xs font-semibold tabular-nums ${active ? 'text-blue-200' : 'text-slate-200'}`}>
            {sample.id}
          </p>
          {unsaved && (
            <span
              title="有未保存修改"
              className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-amber-400"
            />
          )}
        </div>
        <p className={`truncate text-[10px] ${active ? 'text-blue-300/75' : 'text-slate-500'}`}>
          {sample.sex} · {sample.eye} · {sample.age}岁
        </p>
      </div>
    </button>
  );
}
