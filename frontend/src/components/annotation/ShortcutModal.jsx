import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

const GROUPS = [
  {
    title: '绘制与修正工具',
    items: [
      ['B / E / L / G / H', '画笔 / 橡皮 / 套索 / 油漆桶 / 拖动'],
      ['X', '画笔 ⇄ 橡皮快速切换'],
      ['1 – 5', '切换画笔类别（多类别任务）'],
      ['[ / ]', '笔刷大小 ±1 px（Shift + [ / ] 为 ±5）'],
      ['A', '切换橡皮「擦除全部类别」'],
      ['Alt（按住）', '套索 / 油漆桶反转擦除模式'],
      ['Ctrl + Z / Ctrl + Shift + Z', '撤销 / 重做（最多 50 步）'],
    ],
  },
  {
    title: '视图、对照与导航',
    items: [
      ['V（按住）', '临时隐藏全部掩膜对照原图'],
      ['O', '原位切换底图 OCTA ⇄ OCT'],
      ['Space（按住）/ 右键拖动', '临时平移画布'],
      ['滚轮 / + / - / 0', '缩放（最高 32x）/ 适应窗口'],
      ['Ctrl + S', '立即保存当前标注'],
      ['Ctrl + Enter', '完成当前样本并跳至下一张未完成'],
      ['Shift + ← / →', '上一张 / 下一张样本'],
      ['← / →', '上一张 / 下一张切片（FAZ 3D / 分层）'],
      ['?', '打开 / 关闭此快捷键面板'],
    ],
  },
];

/**
 * 快捷键速查弹层（? 键或顶栏按钮触发）。
 * @param {{open: boolean, onClose: () => void}} props
 */
export default function ShortcutModal({ open, onClose }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-white/10 bg-slate-900 p-5 text-slate-100 shadow-2xl"
        onClick={event => event.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between border-b border-white/10 pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-blue-400" />
            <h2 className="text-sm font-semibold">标注工作台快捷键</h2>
            <span className="text-[11px] text-slate-400">中文输入法下同样生效</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
            title="关闭 (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid gap-5 md:grid-cols-2">
          {GROUPS.map(group => (
            <div key={group.title} className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">{group.title}</h3>
              <dl className="space-y-1.5">
                {group.items.map(([keys, desc]) => (
                  <div key={keys} className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5">
                    <dt className="text-xs text-slate-300">{desc}</dt>
                    <dd className="shrink-0 font-mono text-[11px] text-blue-300">{keys}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>

        <p className="mt-4 border-t border-white/10 pt-3 text-[11px] text-slate-400">
          iPad / 触屏：单指或 Apple Pencil 绘制 · 双指平移与捏合缩放 · 套索与油漆桶可在底部工具栏切换「填充 / 擦除」。
        </p>
      </div>
    </div>
  );
}
