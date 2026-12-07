import type { ReactNode } from 'react'

export type StatusBarTone = 'navy' | 'amber' | 'emerald' | 'blue' | 'violet' | 'rose' | 'slate'

const ICON: Record<StatusBarTone, string> = {
  navy: 'text-[#6B655F]', amber: 'text-[#A85A1E]', emerald: 'text-[#3F7D3A]', blue: 'text-[#2F6FA8]', violet: 'text-[#6B5CA5]', rose: 'text-[#B3261E]', slate: 'text-[#6B655F]',
}
const COUNT: Record<StatusBarTone, string> = {
  navy: 'bg-[#EFECE8] text-[#1F1D1B]', amber: 'bg-[#FBEBD9] text-[#7A3F0D]', emerald: 'bg-[#E4EFE2] text-[#2D5229]', blue: 'bg-[#E3ECF5] text-[#1F4A73]',
  violet: 'bg-[#ECE9F5] text-[#4A3F80]', rose: 'bg-[#F9E3E1] text-[#8C1D18]', slate: 'bg-[#EFECE8] text-[#45413D]',
}

export interface StatusBarItem { key: string; label: string; count: number; icon: ReactNode; tone?: StatusBarTone }

/** One-row status bar (36–40 px): icon, label and count per state. With `onChange` it filters the table; without it,
 *  it is informational. Counts must come from the page's real data. */
export function InlineStatusBar({ label, items, active, onChange, loading }: {
  label: string; items: StatusBarItem[]; active?: string; onChange?: (key: string) => void; loading?: boolean
}) {
  return <div role="group" aria-label={label} className="flex flex-wrap items-center gap-x-1 rounded-jrm border border-jrm-line bg-jrm-surface px-1.5 py-1 shadow-jrm-card">
    {items.map((item, i) => {
      const tone = item.tone || 'navy'
      const on = active === item.key
      const body = <>
        <span aria-hidden className={`[&>svg]:h-4 [&>svg]:w-4 ${ICON[tone]}`}>{item.icon}</span>
        {item.label}
        <span className={`min-w-7 rounded-full px-2 py-0.5 text-center text-xs font-semibold tabular-nums ${COUNT[tone]}`}>{loading ? '—' : item.count}</span>
      </>
      return <div key={item.key} className="flex items-center">
        {i > 0 && <span aria-hidden className="mr-1 h-5 w-px bg-[#E2DED9]" />}
        {onChange
          ? <button type="button" aria-pressed={on} onClick={() => onChange(item.key)}
              className={`flex h-10 items-center gap-2 rounded-md border-b-2 px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-jrm-navy ${on ? 'border-[#1F1D1B] font-semibold text-[#1F1D1B]' : 'border-transparent text-[#5E5954] hover:bg-[#F5F4F2] hover:text-[#1F1D1B]'}`}>{body}</button>
          : <div className="flex h-10 items-center gap-2 px-3 text-sm text-[#5E5954]">{body}</div>}
      </div>
    })}
  </div>
}
