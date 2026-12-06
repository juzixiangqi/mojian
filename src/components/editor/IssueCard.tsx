/** 悬浮在标注上的说明卡片：只读、不拦截鼠标，避免打断写作 */
import type { CSSProperties } from 'react'
import type { Issue } from '../../types/api'
import { chapterTitle, useChapterMap } from '../../utils/chapters'
import { quoteExcerpt } from '../../utils/format'
import {
  resolveIssueLabel,
  resolveIssueVisual,
  SEVERITY_LABEL,
  VISUAL_DOT_CLASS,
  VISUAL_TEXT_CLASS,
} from '../../utils/issueMeta'

interface IssueCardProps {
  issue: Issue
  /** 标注所在的屏幕矩形，用于定位卡片 */
  rect: DOMRect
}

const CARD_WIDTH = 320
const CARD_ESTIMATED_HEIGHT = 220

export function IssueCard({ issue, rect }: IssueCardProps) {
  const chapters = useChapterMap()
  const visual = resolveIssueVisual(issue.type)

  const left = Math.min(Math.max(16, rect.left), window.innerWidth - CARD_WIDTH - 16)
  const showAbove = rect.bottom + CARD_ESTIMATED_HEIGHT > window.innerHeight
  const style: CSSProperties = showAbove
    ? { left, bottom: window.innerHeight - rect.top + 8, width: CARD_WIDTH }
    : { left, top: rect.bottom + 8, width: CARD_WIDTH }

  return (
    <div
      role="tooltip"
      style={style}
      className="pointer-events-none fixed z-20 max-h-[320px] overflow-hidden rounded-md border border-border bg-panel p-3 shadow-panel"
    >
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${VISUAL_DOT_CLASS[visual]}`} />
        <span className={`text-[12px] ${VISUAL_TEXT_CLASS[visual]}`}>{resolveIssueLabel(issue.type)}</span>
        <span className="text-[12px] text-muted">严重程度 {SEVERITY_LABEL[issue.severity]}</span>
      </div>

      <p className="mt-2 text-[13px] leading-relaxed text-ink">{issue.message}</p>

      <p className="mt-2 border-l-2 border-border pl-2 font-serif text-[13px] leading-relaxed text-muted">
        {quoteExcerpt(issue.excerpt)}
      </p>

      {issue.evidence.length > 0 ? (
        <div className="mt-2 space-y-1">
          {issue.evidence.map((item, index) => (
            <p key={`${item.chapter_id}-${index}`} className="text-[12px] leading-relaxed text-muted">
              {chapterTitle(chapters, item.chapter_id)}：{quoteExcerpt(item.excerpt)}
            </p>
          ))}
        </div>
      ) : null}

      <p className="mt-2 text-[11px] text-muted">点击标注可在审阅中查看</p>
    </div>
  )
}
