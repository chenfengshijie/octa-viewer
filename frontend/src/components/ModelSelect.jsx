/**
 * 模型选择器：不可用的模型禁用并标注“暂未接入”。支持浅色与工作台深色紧凑模式。
 */
export default function ModelSelect({ models, value, onChange, disabled = false, dark = false, compact = false }) {
  return (
    <label className="block">
      {!compact && (
        <span className={`mb-1 block text-xs font-medium ${dark ? 'text-slate-400' : 'text-slate-500'}`}>模型</span>
      )}
      <select
        className={dark ? 'ws-select' : 'select-input'}
        value={value}
        disabled={disabled || models.length === 0}
        onChange={event => onChange(event.target.value)}
      >
        {models.length === 0 ? (
          <option value="">暂无可用模型</option>
        ) : (
          <>
            {!models.some(m => m.id === value) && <option value="">选择模型</option>}
            {models.map(model => (
              <option key={model.id} value={model.id} disabled={!model.available}>
                {model.available ? model.name : `${model.name} · 暂未接入`}
              </option>
            ))}
          </>
        )}
      </select>
    </label>
  );
}
