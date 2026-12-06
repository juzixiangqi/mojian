/**
 * 时间线 Tab：按章节分组的垂直时间轴。
 * 后端的事件没有关联 issue 字段，冲突改按「该章是否有未处理的 timeline issue」判断，
 * 并在分组标题下直接列出冲突内容，点击可跳到正文对应位置。
 */
import { useEffect, useMemo, useRef } from 'react'
import { useBookStore } from '../../store/useBookStore'
import { useIssueStore } from '../../store/useIssueStore'
import { jumpToText } from '../../store/useJumpStore'
import { useTimelineStore } from '../../store/useTimelineStore'
import type { TimelineEvent } from '../../types/api'
import { chapterTitle, useChapterMap } from '../../utils/chapters'
import { EmptyState } from '../common/EmptyState'

export function TimelineTab() {
  const bookId = useBookStore((state) => state.book?.id ?? null)
  const chapters = useChapterMap()
  const events = useTimelineStore((state) => state.events)
  const loading = useTimelineStore((state) => state.loading)
  const error = useTimelineStore((state) => state.error)
  const load = useTimelineStore((state) => state.load)
  const issuesByChapter = useIssueStore((state) => state.issuesByChapter)
  const loadIssues = useIssueStore((state) => state.loadIssues)

  const requestedRef = useRef<string | null>(null)

  useEffect(() => {
    if (!bookId || requestedRef.current === bookId) return
    requestedRef.current = bookId
    void load(bookId)
  }, [bookId, load])

  /** 冲突判断依赖本章 issue，事件出现的章节都补齐一次 */
  useEffect(() => {
    const chapterIds = new Set(events.map((event) => event.chapter_id))
    for (const chapterId of chapterIds) {
      if (chapterId && issuesByChapter[chapterId] === undefined) void loadIssues(chapterId)
    }
  }, [events, issuesByChapter, loadIssues])

  const groups = useMemo(() => {
    const grouped = new Map<string, TimelineEvent[]>()
    for (const event of events) {
      const list = grouped.get(event.chapter_id)
      if (list) list.push(event)
      else grouped.set(event.chapter_id, [event])
    }
    return [...grouped.entries()].sort(
      (a, b) => (chapters.get(a[0])?.sort_order ?? 0) - (chapters.get(b[0])?.sort_order ?? 0),
    )
  }, [events, chapters])

  /** 该章未处理的 timeline 类型 issue */
  const conflictsOf = (chapterId: string) =>
    (issuesByChapter[chapterId] ?? []).filter((issue) => issue.type === 'timeline' && issue.status === 'open')

  /** 事件自身关联的 issue（后端可能给了 id 但该章 issue 尚未加载） */
  const issueOf = (event: TimelineEvent) =>
    event.issue_id === null
      ? undefined
      : (issuesByChapter[event.chapter_id] ?? []).find((issue) => issue.id === event.issue_id)

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center justify-between px-4 pt-3 pb-2">
        <h2 className="text-[12px] text-muted">故事内时间线</h2>
        <span className="text-[12px] text-muted">{events.length > 0 ? `${events.length} 个事件` : ''}</span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
        {loading && events.length === 0 ? <p className="py-6 text-[13px] text-muted">加载中…</p> : null}

        {!loading && events.length === 0 ? (
          <EmptyState title="时间线还是空的。" hint="写下带时间线索的段落，我会把它们排到这里。" />
        ) : null}

        {groups.map(([chapterId, chapterEvents]) => {
          const conflicts = conflictsOf(chapterId)
          /** 已被事件命中的 issue 不再在章节级重复列出 */
          const matchedIds = new Set(chapterEvents.map((event) => event.issue_id).filter(Boolean))
          const unmatched = conflicts.filter((issue) => !matchedIds.has(issue.id))
          return (
            <section key={chapterId} className="mb-5">
              <div className="mb-2 flex items-center gap-2">
                <h3 className="text-[12px] text-muted">{chapterTitle(chapters, chapterId)}</h3>
                {conflicts.length > 0 ? (
                  <span className="rounded bg-hover px-1.5 py-0.5 text-[11px] text-error">
                    时间冲突 {conflicts.length} 项
                  </span>
                ) : null}
              </div>

              <ol className="ml-1 space-y-3 border-l border-border pl-4">
                {chapterEvents.map((event) => {
                  const issue = issueOf(event)
                  // 只有事件自身被后端唯一命中时才标红；章节里有冲突不代表整组都冲突
                  const conflict = event.issue_id !== null
                  return (
                    <li key={event.id} className="relative">
                      <span
                        className={`absolute top-1.5 -left-[21px] h-2 w-2 rounded-full ${
                          conflict ? 'bg-error' : 'bg-border'
                        }`}
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded bg-hover px-1.5 py-0.5 text-[11px] ${
                            conflict ? 'text-error' : 'text-muted'
                          }`}
                        >
                          {event.story_time}
                        </span>
                        {conflict ? <span className="text-[11px] text-error">时间冲突</span> : null}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          issue
                            ? jumpToText(issue.chapter_id, issue.start_offset, issue.end_offset, issue.excerpt)
                            : jumpToText(chapterId, 0, 0)
                        }
                        className={`mt-1 block text-left text-[13px] leading-relaxed hover:underline ${
                          conflict ? 'text-error' : 'text-ink'
                        }`}
                      >
                        {event.description}
                      </button>
                    </li>
                  )
                })}
              </ol>

              {unmatched.length > 0 ? (
                <ul className="mt-2 space-y-1.5 rounded-md border border-border border-l-2 border-l-error bg-bg p-2.5">
                  <li className="text-[11px] text-muted">本章还有未对应到具体事件的冲突</li>
                  {unmatched.map((issue) => (
                    <li key={issue.id}>
                      <button
                        type="button"
                        onClick={() => jumpToText(issue.chapter_id, issue.start_offset, issue.end_offset, issue.excerpt)}
                        className="block w-full text-left hover:underline"
                      >
                        <p className="text-[12px] leading-relaxed text-error">{issue.message}</p>
                        <p className="mt-0.5 font-serif text-[12px] leading-relaxed text-muted">「{issue.excerpt}」</p>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          )
        })}

        {error ? <p className="mt-3 text-[12px] text-error">{error}</p> : null}
      </div>
    </div>
  )
}
