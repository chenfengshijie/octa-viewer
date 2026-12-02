import { X } from 'lucide-react';

/**
 * 工作台主画布 + 右侧检查器布局（4 个任务视图共用）。
 * - ≥xl：右侧固定 288px 窄检查器（可由顶栏按钮折叠，画布自动撑满）
 * - <xl（iPad / 手机）：检查器改为右侧滑出抽屉，画布默认占满整个工作区
 */
export default function WorkspaceSplit({ canvas, inspector, inspectorOpen, onCloseInspector }) {
  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      {/* 中间大画布区 */}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-2 sm:p-3">
        {canvas}
      </div>

      {/* ≥xl 桌面停靠式检查器 */}
      {inspectorOpen && (
        <aside className="ws-scroll hidden h-full w-72 shrink-0 overflow-y-auto border-l border-white/[0.08] bg-slate-900/75 p-3 xl:block">
          <div className="space-y-3">{inspector}</div>
        </aside>
      )}

      {/* <xl 平板 / 手机抽屉式检查器 */}
      {inspectorOpen && (
        <div className="fixed inset-0 z-40 xl:hidden">
          <div
            className="absolute inset-0 bg-black/55 backdrop-blur-[1px]"
            onClick={onCloseInspector}
            aria-hidden="true"
          />
          <aside className="ws-scroll absolute inset-y-0 right-0 flex w-80 max-w-[88vw] flex-col border-l border-white/10 bg-slate-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2.5">
              <span className="text-xs font-semibold text-slate-200">图层与参数</span>
              <button
                type="button"
                onClick={onCloseInspector}
                className="rounded-lg p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
                title="关闭面板"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="ws-scroll min-h-0 flex-1 space-y-3 overflow-y-auto p-3">{inspector}</div>
          </aside>
        </div>
      )}
    </div>
  );
}
