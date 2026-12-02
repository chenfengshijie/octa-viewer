import { AlertCircle, CheckCircle2, Info } from 'lucide-react';

/**
 * 轻量悬浮提示条（位于工作台顶栏下方居中，不阻塞绘制操作）。
 * @param {{toast: {id: number, message: string, tone?: 'success'|'info'|'error'}|null}} props
 */
export default function Toast({ toast }) {
  if (!toast) return null;
  const tone = toast.tone ?? 'info';
  const styles =
    tone === 'success'
      ? 'border-emerald-500/30 bg-emerald-950/90 text-emerald-200'
      : tone === 'error'
        ? 'border-red-500/40 bg-red-950/90 text-red-200'
        : 'border-white/15 bg-slate-900/95 text-slate-100';
  const Icon = tone === 'success' ? CheckCircle2 : tone === 'error' ? AlertCircle : Info;

  return (
    <div className="pointer-events-none fixed left-1/2 top-14 z-50 -translate-x-1/2 px-3">
      <div
        role="status"
        className={`flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium shadow-xl backdrop-blur-md ${styles}`}
      >
        <Icon className="h-3.5 w-3.5 shrink-0" />
        <span>{toast.message}</span>
      </div>
    </div>
  );
}
