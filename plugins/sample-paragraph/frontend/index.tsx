// 「长段落提醒」插件的前端入口：在右栏加一个「段落」面板，列出本章过长段落，点击定位正文。
import { AlignLeft } from 'lucide-react'
import type { FrontendPluginContext, PanelProps } from '../../../src/plugins/types'

/** 插件自己的 issue 类型；后端与服务端约定为 long_paragraph */
const ISSUE_TYPE = 'long_paragraph'

function ParagraphPanel({ issues, ui }: PanelProps) {
  const rows = issues.filter((issue) => issue.type === ISSUE_TYPE && issue.status === 'open')

  if (rows.length === 0) {
    return (
      <div className="px-4 py-8">
        <p className="text-[13px] leading-relaxed text-muted">本章没有过长的段落，读起来很轻快。</p>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-baseline gap-2 px-4 pt-3 pb-2">
        <h2 className="text-[12px] text-muted">段落</h2>
        <span className="text-[12px] text-muted">{rows.length} 处偏长</span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
        <ul className="space-y-2">
          {rows.map((issue) => {
            const length = Math.max(0, issue.end_offset - issue.start_offset)
            return (
              <li key={issue.id}>
                <button
                  type="button"
                  onClick={() => ui.jumpToText(issue.chapter_id, issue.start_offset, issue.end_offset, issue.excerpt)}
                  className="block w-full rounded-md border border-border border-l-2 border-l-info bg-bg p-3 text-left hover:bg-hover"
                >
                  <span className="text-[12px] text-info">本段 {length} 字，超过阈值</span>
                  <p className="mt-1.5 line-clamp-3 font-serif text-[13px] leading-relaxed text-muted">
                    「{issue.excerpt}」
                  </p>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

export function register(ctx: FrontendPluginContext) {
  return ctx.registerPanelTab({
    id: 'sample-paragraph',
    label: '段落',
    icon: AlignLeft,
    order: 60,
    component: ParagraphPanel,
  })
}
