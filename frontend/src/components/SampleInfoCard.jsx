import { Info } from 'lucide-react';

/**
 * 样本信息卡（性别 / 眼别 / 年龄等）。深色紧凑模式下以标签行呈现，节省右侧检查器空间。
 */
export default function SampleInfoCard({ sample, dark = false }) {
  if (!sample) return null;

  if (dark) {
    const tags = [sample.disease, sample.sex, sample.eye, `${sample.age}岁`].filter(Boolean);
    return (
      <div className="ws-card px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
            <Info className="h-3.5 w-3.5 text-blue-400" />
            <span className="tabular-nums">{sample.id}</span>
          </span>
          <div className="flex flex-wrap items-center justify-end gap-1">
            {tags.map(tag => (
              <span
                key={tag}
                className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-slate-300"
              >
                {tag}
              </span>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const rows = [
    ['样本编号', sample.id],
    ['分型', sample.disease],
    ['性别', sample.sex],
    ['眼别', sample.eye],
    ['年龄', `${sample.age}岁`],
  ];
  return (
    <div className="card p-4">
      <h3 className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-slate-700">
        <Info className="h-4 w-4 text-blue-600" /> 样本信息
      </h3>
      <dl className="space-y-1.5 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between">
            <dt className="text-slate-400">{label}</dt>
            <dd className="font-medium tabular-nums text-slate-700">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
