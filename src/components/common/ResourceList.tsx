/** 资源余额与流水：账本 Tab 与人物详情共用，点条目展开流水 */
import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { ResourceBalance } from '../../types/api'
import { quoteExcerpt } from '../../utils/format'

const HOLDER_LABEL: Record<ResourceBalance['holder_type'], string> = {
  character: '人物',
  setting: '设定',
}

function formatAmount(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100)
}

export function ResourceList({
  items,
  showHolder = true,
}: {
  items: ResourceBalance[]
  /** 人物详情里持有者就是当前人物，可以省掉 */
  showHolder?: boolean
}) {
  const [expanded, setExpanded] = useState<string | null>(null)

  return (
    <ul className="space-y-2">
      {items.map((item) => {
        const key = `${item.holder_type}-${item.holder_id}-${item.item}`
        const open = expanded === key
        const negative = item.balance < 0

        return (
          <li key={key} className="rounded-md border border-border bg-bg p-3">
            <button
              type="button"
              onClick={() => setExpanded(open ? null : key)}
              className="flex w-full items-start gap-1.5 text-left"
            >
              {open ? (
                <ChevronDown className="mt-1 h-3.5 w-3.5 shrink-0 text-muted" />
              ) : (
                <ChevronRight className="mt-1 h-3.5 w-3.5 shrink-0 text-muted" />
              )}
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-serif text-[15px] text-ink">{item.item}</span>
                  <span
                    className={`shrink-0 font-mono text-[15px] ${negative ? 'text-error' : 'text-ink'}`}
                    title={negative ? '余额为负：已经透支' : undefined}
                  >
                    {formatAmount(item.balance)}
                    {item.unit}
                  </span>
                </span>
                <span className="mt-1 block text-[12px] leading-relaxed text-muted">
                  {showHolder ? `${item.holder_name} · ${HOLDER_LABEL[item.holder_type]}` : null}
                  {item.latest_chapter_sort_order > 0 ? (
                    <span className={showHolder ? 'ml-2' : undefined}>
                      最近变动：第 {item.latest_chapter_sort_order} 章
                      {item.latest_chapter_title ? ` · ${item.latest_chapter_title}` : ''}
                    </span>
                  ) : null}
                </span>
              </span>
            </button>

            {open ? (
              <div className="mt-2 space-y-2 border-t border-border pt-2">
                {item.flows.length === 0 ? <p className="text-[12px] text-muted">还没有流水记录。</p> : null}
                {item.flows.map((flow) => (
                  <div key={flow.id}>
                    <div className="flex items-baseline justify-between gap-2 text-[12px]">
                      <span className="text-muted">
                        第 {flow.chapter_sort_order} 章
                        {flow.chapter_title ? ` · ${flow.chapter_title}` : ''}
                      </span>
                      <span className={flow.delta < 0 ? 'font-mono text-error' : 'font-mono text-ink'}>
                        {flow.delta > 0 ? `+${formatAmount(flow.delta)}` : formatAmount(flow.delta)}
                        {flow.unit || item.unit}
                      </span>
                    </div>
                    {flow.reason ? (
                      <p className="mt-0.5 text-[12px] leading-relaxed text-ink">{flow.reason}</p>
                    ) : null}
                    {flow.evidence_quote ? (
                      <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
                        「{quoteExcerpt(flow.evidence_quote)}」
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
