/** 审阅 Tab：当前章节的 issue 列表，按严重程度排序 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useBookStore } from '../../store/useBookStore'
import { useIssueStore } from '../../store/useIssueStore'
import { jumpToText } from '../../store/useJumpStore'
import type { Issue, IssueStatus } from '../../types/api'
import { chapterTitle, useChapterMap } from '../../utils/chapters'
import { quoteExcerpt } from '../../utils/format'
import {
  resolveIssueLabel,
  resolveIssueVisual,
  SEVERITY_LABEL,
  sortIssues,
  VISUAL_BORDER_CLASS,
  VISUAL_DOT_CLASS,
  VISUAL_TEXT_CLASS,
} from '../../utils/issueMeta'
import { EmptyState } from '../common/EmptyState'

const HANDLED_LABEL: Record<IssueStatus, string> = {
  open: '待处理',
  ignored: '已忽略',
  dismissed_false_positive: '标记为误报',
  resolved: '已解决',
}

const ACTION_CLASS =
  'rounded-md border border-border px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink'

interface IssueItemProps {
  issue: Issue
  focused: boolean
  handled: boolean
  onOpen: (issue: Issue) => void
  onStatus: (issueId: string, status: IssueStatus) => void
  onRegister: (issue: Issue) => void
}

function IssueItem({ issue, focused, handled, onOpen, onStatus, onRegister }: IssueItemProps) {
  const chapters = useChapterMap()
  const visual = resolveIssueVisual(issue.type)
  const isForeshadow = issue.type === 'foreshadow_suggestion'

  return (
    <li
      data-issue-id={issue.id}
      className={`rounded-md border border-border border-l-2 bg-bg p-3 ${VISUAL_BORDER_CLASS[visual]} ${
        focused ? 'ring-1 ring-info' : ''
      }`}
    >
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${VISUAL_DOT_CLASS[visual]}`} />
        <span className={`text-[12px] ${VISUAL_TEXT_CLASS[visual]}`}>{resolveIssueLabel(issue.type)}</span>
        <span className="text-[12px] text-muted">严重程度 {SEVERITY_LABEL[issue.severity]}</span>
        {isForeshadow && !handled ? (
          <span className="ml-auto rounded bg-hover px-1.5 py-0.5 text-[11px] text-foreshadow">待确认</span>
        ) : null}
        {handled ? <span className="ml-auto text-[11px] text-muted">{HANDLED_LABEL[issue.status]}</span> : null}
      </div>

      <button
        type="button"
        onClick={() => onOpen(issue)}
        className="mt-2 block w-full text-left font-serif text-[15px] leading-relaxed text-ink hover:underline"
      >
        {quoteExcerpt(issue.excerpt)}
      </button>

      <p className="mt-1 text-[13px] leading-relaxed text-muted">{issue.message}</p>

      {issue.evidence.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {issue.evidence.map((item, index) => (
            <li key={`${item.chapter_id}-${index}`}>
              <button
                type="button"
                onClick={() => jumpToText(item.chapter_id, 0, 0, item.excerpt)}
                className="text-left text-[12px] leading-relaxed text-muted hover:text-ink hover:underline"
              >
                {chapterTitle(chapters, item.chapter_id)}：{quoteExcerpt(item.excerpt)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {handled ? (
          <button type="button" onClick={() => onStatus(issue.id, 'open')} className={ACTION_CLASS}>
            恢复
          </button>
        ) : isForeshadow ? (
          <>
            <button
              type="button"
              onClick={() => onRegister(issue)}
              className="rounded-md border border-foreshadow px-2 py-1 text-[12px] text-foreshadow hover:bg-hover"
            >
              登记为伏笔
            </button>
            <button type="button" onClick={() => onStatus(issue.id, 'ignored')} className={ACTION_CLASS}>
              忽略
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => onStatus(issue.id, 'ignored')} className={ACTION_CLASS}>
              忽略
            </button>
            <button
              type="button"
              onClick={() => onStatus(issue.id, 'dismissed_false_positive')}
              className={ACTION_CLASS}
            >
              标记误报
            </button>
          </>
        )}
      </div>
    </li>
  )
}

export function ReviewTab() {
  const chapterId = useBookStore((state) => state.chapter?.id ?? null)
  const bookId = useBookStore((state) => state.book?.id ?? null)
  const issues = useIssueStore((state) => (chapterId ? state.issuesByChapter[chapterId] : undefined))
  const loading = useIssueStore((state) => state.loading)
  const analysisError = useIssueStore((state) => state.analysisError)
  const focusedIssueId = useIssueStore((state) => state.focusedIssueId)
  const focusNonce = useIssueStore((state) => state.focusNonce)
  const setIssueStatus = useIssueStore((state) => state.setIssueStatus)
  const registerForeshadow = useIssueStore((state) => state.registerForeshadow)
  const markSeen = useIssueStore((state) => state.markSeen)

  const listRef = useRef<HTMLUListElement>(null)
  const [showHandled, setShowHandled] = useState(false)

  const open = useMemo(() => sortIssues((issues ?? []).filter((issue) => issue.status === 'open')), [issues])
  const handled = useMemo(() => (issues ?? []).filter((issue) => issue.status !== 'open'), [issues])

  /** 点击正文标注后滚动到对应条目 */
  useEffect(() => {
    if (!focusedIssueId) return
    const node = listRef.current?.querySelector<HTMLElement>(`[data-issue-id="${focusedIssueId}"]`)
    node?.scrollIntoView({ block: 'nearest' })
  }, [focusedIssueId, focusNonce])

  const handleOpen = (issue: Issue) => {
    if (chapterId) markSeen(chapterId)
    jumpToText(issue.chapter_id, issue.start_offset, issue.end_offset, issue.excerpt)
  }

  const handleRegister = (issue: Issue) => {
    if (!bookId) return
    void registerForeshadow(issue, bookId)
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center justify-between px-4 pt-3 pb-2">
        <h2 className="text-[12px] text-muted">本章审阅</h2>
        <span className="text-[12px] text-muted">{open.length > 0 ? `${open.length} 项待处理` : ''}</span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
        {issues === undefined && loading ? <p className="px-2 py-6 text-[13px] text-muted">加载中…</p> : null}

        {issues !== undefined && open.length === 0 ? (
          <EmptyState title="这一章暂时没有发现问题。" hint="继续写，保存后我会再检查一遍。" />
        ) : null}

        <ul ref={listRef} className="space-y-2">
          {open.map((issue) => (
            <IssueItem
              key={issue.id}
              issue={issue}
              focused={issue.id === focusedIssueId}
              handled={false}
              onOpen={handleOpen}
              onStatus={(issueId, status) => void setIssueStatus(issueId, status)}
              onRegister={handleRegister}
            />
          ))}
        </ul>

        {handled.length > 0 ? (
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setShowHandled((value) => !value)}
              className="rounded-md px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink"
            >
              已处理 {handled.length} 项 {showHandled ? '收起' : '展开'}
            </button>
            {showHandled ? (
              <ul className="mt-2 space-y-2">
                {handled.map((issue) => (
                  <IssueItem
                    key={issue.id}
                    issue={issue}
                    focused={issue.id === focusedIssueId}
                    handled
                    onOpen={handleOpen}
                    onStatus={(issueId, status) => void setIssueStatus(issueId, status)}
                    onRegister={handleRegister}
                  />
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {analysisError ? <p className="mt-3 px-2 text-[12px] text-error">{analysisError}</p> : null}
      </div>
    </div>
  )
}
