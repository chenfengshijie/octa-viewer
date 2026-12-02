import { Eye, Pencil, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import ModelSelect from '../ModelSelect.jsx';

/**
 * 工作台右侧精简版「标注版本与模型」面板。
 * 合并了原来的 InferenceCard + AnnotationCard 版本区，省去冗余的"运行推理"大卡片与重复画笔按钮。
 */
export default function VersionPanel({
  user,
  editing,
  dirty,
  saving,
  myVersion,
  viewing,
  annotators = [],
  onViewChange,
  onStartFromGt,
  onDiscard,
  onResetToGt,
  onOpenAuth,
  models = [],
  model = '',
  onModelChange,
  onReload,
  running = false,
  result = null,
  error = null,
  editableTask = true,
}) {
  const viewingOther = Boolean(viewing && user && viewing !== user.username);
  const viewingGtWithMine = Boolean(user && myVersion && viewing === '');

  return (
    <div className="ws-card space-y-3 p-3.5">
      {/* 标注版本切换（可编辑任务） */}
      {editableTask && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
              <Eye className="h-3.5 w-3.5 text-blue-400" /> 标注版本
            </h3>
            {!user && onOpenAuth && (
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="text-[11px] font-medium text-blue-400 transition hover:text-blue-300"
              >
                登录后编辑
              </button>
            )}
          </div>

          <div className="space-y-1">
            <VersionRow
              label="原始 GT"
              sub="数据自带"
              active={viewing === ''}
              onClick={() => onViewChange?.('')}
            />
            {annotators.map(a => {
              const mine = Boolean(user && a.username === user.username);
              return (
                <VersionRow
                  key={a.username}
                  label={a.username}
                  sub={a.n_saves ? `${a.n_saves} 次保存` : ''}
                  title={`${a.username} 的标注 · ${a.updated_at ?? ''}`}
                  active={viewing === a.username}
                  mine={mine}
                  onClick={() => onViewChange?.(a.username)}
                />
              );
            })}
          </div>

          {/* 只读提示与一键回编辑 */}
          {(viewingOther || viewingGtWithMine) && user && (
            <div className="rounded-lg border border-blue-500/25 bg-blue-500/10 p-2.5 text-[11px] leading-relaxed text-blue-200">
              <p>
                {viewingOther
                  ? `当前正在只读查看 ${viewing} 的标注。`
                  : '当前正在只读对照原始 GT，避免误覆盖你的已保存版本。'}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {myVersion ? (
                  <button
                    type="button"
                    onClick={() => onViewChange?.(user.username)}
                    className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-blue-500"
                  >
                    <Pencil className="h-3 w-3" /> 回到我的版本编辑
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onViewChange?.('')}
                    className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-blue-500"
                  >
                    <Pencil className="h-3 w-3" /> 基于 GT 开始编辑
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 放弃未保存修改 / 恢复原始 GT */}
          {user && (dirty || myVersion) && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {editing && dirty && onDiscard && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={onDiscard}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1.5 text-[11px] text-slate-300 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
                >
                  <RotateCcw className="h-3 w-3" /> 放弃修改
                </button>
              )}
              {myVersion && onResetToGt && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={onResetToGt}
                  title="删除我的版本，恢复原始 GT"
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-red-500/20 bg-red-500/[0.06] px-2 py-1.5 text-[11px] text-red-400 transition hover:bg-red-500/15 disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" /> 恢复 GT
                </button>
              )}
            </div>
          )}

          {!editing && !viewingOther && !viewingGtWithMine && user && onStartFromGt && (
            <button
              type="button"
              onClick={onStartFromGt}
              className="btn-primary h-8 w-full text-xs"
            >
              <Pencil className="h-3.5 w-3.5" /> 进入标注
            </button>
          )}
        </div>
      )}

      {/* 模型与重新加载 */}
      <div className={editableTask ? 'border-t border-white/[0.08] pt-3' : ''}>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-medium text-slate-400">推理来源</span>
          {result && typeof result.latency_ms === 'number' && (
            <span className="rounded bg-teal-500/15 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-teal-300">
              {result.latency_ms} ms
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <ModelSelect models={models} value={model} onChange={onModelChange} disabled={!models.length} dark compact />
          </div>
          <button
            type="button"
            onClick={onReload}
            disabled={running}
            title="重新加载推理结果"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-slate-300 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <p className="rounded-lg border border-red-500/30 bg-red-950/60 px-2.5 py-1.5 text-[11px] leading-relaxed text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

function VersionRow({ label, sub, title, active, mine, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title ?? label}
      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition ${
        active
          ? 'bg-blue-500/20 font-medium text-blue-200 ring-1 ring-blue-500/40'
          : 'text-slate-300 hover:bg-white/[0.06]'
      }`}
    >
      <span className="truncate">{label}</span>
      <span className="flex shrink-0 items-center gap-1.5">
        {sub && <span className="text-[10px] text-slate-500">{sub}</span>}
        {mine && <span className="rounded bg-blue-500/30 px-1.5 py-0.5 text-[10px] text-blue-200">我的</span>}
      </span>
    </button>
  );
}
