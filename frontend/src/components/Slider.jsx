/**
 * 通用滑杆：标签左、当前值右（tabular-nums），支持浅色 / 深色工作台主题。
 */
export default function Slider({
  label,
  min,
  max,
  value,
  onChange,
  format,
  disabled = false,
  dark = false,
}) {
  return (
    <div className={disabled ? 'opacity-45' : undefined}>
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className={dark ? 'text-slate-400' : 'text-slate-500'}>{label}</span>
        <span className={`font-medium tabular-nums ${dark ? 'text-slate-200' : 'text-slate-700'}`}>
          {format ? format(value) : value}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        disabled={disabled}
        onChange={event => onChange(Number(event.target.value))}
        className={`h-1.5 w-full cursor-pointer coarse:h-2.5 ${dark ? 'accent-blue-500' : 'accent-blue-600'}`}
      />
    </div>
  );
}
