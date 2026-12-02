/**
 * 量化指标卡片：标签 + 大号数值（tabular-nums）+ 单位。
 */
export default function MetricCard({ label, value, unit, dark = false }) {
  const display = value === null || value === undefined ? '—' : value;
  return (
    <div className={dark ? 'ws-card px-3 py-2.5' : 'card px-4 py-3'}>
      <p className={`truncate text-[11px] ${dark ? 'text-slate-400' : 'text-slate-400'}`}>{label}</p>
      <p className={`mt-0.5 text-base font-semibold tabular-nums ${dark ? 'text-slate-100' : 'text-xl text-slate-800'}`}>
        {display}
        {unit && display !== '—' && (
          <span className={`ml-1 text-[11px] font-normal ${dark ? 'text-slate-500' : 'text-slate-400'}`}>{unit}</span>
        )}
      </p>
    </div>
  );
}
