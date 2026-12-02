/**
 * 类别开关 chips：色点 + 名称，点击切换显隐。支持浅色 / 深色工作台主题。
 */
export default function ClassChips({ classes, active, onToggle, dark = false }) {
  if (!classes?.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {classes.map(cls => {
        const on = active[cls.key] !== false;
        return (
          <button
            key={cls.key}
            type="button"
            onClick={() => onToggle(cls.key)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
              dark
                ? on
                  ? 'border-white/15 bg-white/[0.08] text-slate-100 hover:border-white/25'
                  : 'border-white/[0.06] bg-white/[0.02] text-slate-500'
                : on
                  ? 'border-slate-300 bg-white text-slate-700 shadow-sm hover:border-slate-400'
                  : 'border-slate-200 bg-slate-100 text-slate-400'
            }`}
          >
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: cls.color, opacity: on ? 1 : 0.3 }} />
            {cls.name}
          </button>
        );
      })}
    </div>
  );
}
