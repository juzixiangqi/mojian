/**
 * 体检报告：全书统计、重点问题、按章列表与筛选。
 * 点击问题复用 jumpToText 定位正文；关闭后焦点回到触发按钮。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ChevronRight, RefreshCw, Stethoscope, X } from 'lucide-react'
import { api } from '../../services/api'
import { jumpToText } from '../../store/useJumpStore'
import type {
  ChapterAnalysisStatus,
  CheckupReport,
  CheckupTopIssue,
  IssueSeverity,
} from '../../types/api'
import { formatClock, toMessage } from '../../utils/format'
import { resolveIssueLabel, SEVERITY_LABEL } from '../../utils/issueMeta'
import {
  ANALYSIS_STATUS_HINT,
  ANALYSIS_STATUS_LABEL,
  DEFAULT_CHECKUP_FILTERS,
  collectIssueTypes,
  filterChapterTopIssues,
  filterTopIssues,
  hasActiveFilters,
  truncateSummary,
  type CheckupFilters,
} from '../../utils/checkupReport'
import { useDialogFocus } from '../common/useDialogFocus'

const SEVERITY_BADGE: Record<IssueSeverity, string> = {
  high: 'border-error/50 text-error',
  medium: 'border-warning/60 text-warning',
  low: 'border-border text-muted',
}

const STATUS_BADGE: Record<ChapterAnalysisStatus, string> = {
  analyzed: 'border-border text-muted',
  stale: 'border-warning/60 text-warning',
  unanalyzed: 'border-border text-muted',
}

type Phase = 'loading' | 'error' | 'ready'

function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '未知时间'
  return `${date.getMonth() + 1}/${date.getDate()} ${formatClock(iso)}`
}

export function CheckupReportDialog({
  open,
  bookId,
  bookTitle,
  onClose,
  onStartCheckup,
}: {
  open: boolean
  bookId: string | null
  bookTitle: string
  onClose: () => void
  /** 关闭报告并打开全书体检（不自动开始分析） */
  onStartCheckup: () => void
}) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [report, setReport] = useState<CheckupReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filters, setFilters] = useState<CheckupFilters>(DEFAULT_CHECKUP_FILTERS)
  /** 刷新时保留当前报告与筛选，只额外展示加载态 */
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  const dialogRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  /** 丢弃切换书籍或关闭对话框后才返回的旧响应 */
  const requestTokenRef = useRef(0)

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      const token = ++requestTokenRef.current
      if (!bookId) {
        setError('还没有打开的书')
        setPhase('error')
        setRefreshing(false)
        return
      }
      if (mode === 'initial') {
        setPhase('loading')
        setError(null)
      } else {
        setRefreshing(true)
        setRefreshError(null)
      }
      try {
        const data = await api.getCheckupReport(bookId)
        if (token !== requestTokenRef.current) return
        setReport(data)
        setPhase('ready')
      } catch (requestError) {
        if (token !== requestTokenRef.current) return
        const message = toMessage(requestError)
        // 刷新失败时保留旧报告，避免作者刚看到的内容整块消失
        if (mode === 'refresh') {
          setRefreshError(message)
        } else {
          setError(message)
          setPhase('error')
        }
      } finally {
        if (token === requestTokenRef.current) setRefreshing(false)
      }
    },
    [bookId],
  )

  useEffect(() => {
    if (!open) {
      requestTokenRef.current += 1
      return
    }
    requestTokenRef.current += 1
    setReport(null)
    setFilters(DEFAULT_CHECKUP_FILTERS)
    setError(null)
    setRefreshError(null)
    setRefreshing(false)
    void load('initial')
    return () => {
      requestTokenRef.current += 1
    }
  }, [open, bookId, load])

  useDialogFocus(open, dialogRef, () => onCloseRef.current())

  const statusByChapter = useMemo(
    () =>
      new Map<string, ChapterAnalysisStatus>(
        (report?.chapters ?? []).map((chapter) => [chapter.chapter_id, chapter.analysis_status]),
      ),
    [report],
  )
  const bookIssues = useMemo(
    () => (report ? filterTopIssues(report.top_issues, filters, statusByChapter) : []),
    [report, filters, statusByChapter],
  )
  const chapters = useMemo(
    () => (report ? filterChapterTopIssues(report.chapters, filters) : []),
    [report, filters],
  )
  const issueTypes = useMemo(() => (report ? collectIssueTypes(report) : []), [report])

  // 刷新后某个问题类型可能已经消失：把失效的类型筛选恢复为「全部」
  useEffect(() => {
    if (!report) return
    setFilters((prev) =>
      prev.type === 'all' || Object.hasOwn(report.summary.by_type, prev.type) ? prev : { ...prev, type: 'all' },
    )
  }, [report])

  /** 关闭报告后定位到正文：复用现有 issue 高亮/滚动，不新造一套 */
  const jumpToIssue = (issue: CheckupTopIssue, fallbackChapterId: string) => {
    const chapterId = issue.chapter_id ?? fallbackChapterId
    if (!chapterId) return
    onCloseRef.current()
    jumpToText(chapterId, issue.start_offset, issue.end_offset, issue.excerpt || undefined)
  }

  if (!open) return null

  const totalChapters = report?.summary.total_chapters ?? 0
  const emptyBook = (report?.summary.open_issues ?? 0) === 0
  const emptyFiltered =
    !emptyBook &&
    totalChapters > 0 &&
    chapters.length > 0 &&
    bookIssues.length === 0 &&
    chapters.every((chapter) => chapter.top_issues.length === 0)

  const renderIssue = (
    issue: CheckupTopIssue,
    fallbackChapterId: string,
    showChapter: boolean,
  ) => (
    <li key={`${fallbackChapterId}-${issue.id}`}>
      <button
        type="button"
        onClick={() => jumpToIssue(issue, fallbackChapterId)}
        className="group flex w-full items-start gap-2 rounded-md border border-border bg-bg px-3 py-2 text-left hover:bg-hover"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className={`rounded border px-1.5 py-0.5 text-[11px] ${SEVERITY_BADGE[issue.severity]}`}>
              {SEVERITY_LABEL[issue.severity]}
            </span>
            <span className="text-[11px] text-muted">{resolveIssueLabel(issue.type)}</span>
            {showChapter && issue.chapter_title ? (
              <span className="truncate text-[11px] text-muted">· {issue.chapter_title}</span>
            ) : null}
          </span>
          {issue.message ? (
            <span className="mt-1 block text-[12px] leading-relaxed text-ink">{issue.message}</span>
          ) : null}
          {issue.excerpt ? (
            <span className="mt-0.5 block truncate text-[12px] leading-relaxed text-muted">
              “{issue.excerpt}”
            </span>
          ) : null}
        </span>
        <ChevronRight className="mt-1 h-3.5 w-3.5 shrink-0 text-muted group-hover:text-ink" />
      </button>
    </li>
  )

  const refreshReport = () => void load(report ? 'refresh' : 'initial')

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-busy={phase === 'loading' || refreshing}
        aria-labelledby="checkup-report-title"
        tabIndex={-1}
        className="flex max-h-[90vh] w-full max-w-[880px] flex-col rounded-lg border border-border bg-panel shadow-panel outline-none"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 id="checkup-report-title" className="truncate text-[14px] text-ink">
              体检报告 · {bookTitle}
            </h2>
            {report ? (
              <p className="mt-1 text-[12px] text-muted">
                生成于 {formatDateTime(report.generated_at)} · 共 {report.summary.total_chapters} 章 · 已分析{' '}
                {report.summary.analyzed} / 正文已变 {report.summary.stale} / 未分析 {report.summary.unanalyzed}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              title={refreshing ? '正在刷新报告' : '刷新报告'}
              aria-label="刷新报告"
              onClick={refreshReport}
              disabled={phase === 'loading' || refreshing}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              title="关闭"
              aria-label="关闭"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {report ? (
          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-2.5">
            <p className="text-[12px] text-muted">
              待处理问题 <span className="font-mono text-ink">{report.summary.open_issues}</span>
            </p>
            <p className="text-[12px] text-muted">
              高 <span className="font-mono text-error">{report.summary.by_severity.high}</span> · 中{' '}
              <span className="font-mono text-warning">{report.summary.by_severity.medium}</span> · 低{' '}
              <span className="font-mono text-ink">{report.summary.by_severity.low}</span>
            </p>

            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <select
                aria-label="按严重度筛选"
                value={filters.severity}
                onChange={(event) =>
                  setFilters((prev) => ({
                    ...prev,
                    severity: event.target.value as CheckupFilters['severity'],
                  }))
                }
                className="rounded-md border border-border bg-bg px-2 py-1 text-[12px] text-ink"
              >
                <option value="all">严重度：全部</option>
                <option value="high">高</option>
                <option value="medium">中</option>
                <option value="low">低</option>
              </select>
              <select
                aria-label="按类型筛选"
                value={filters.type}
                onChange={(event) => setFilters((prev) => ({ ...prev, type: event.target.value }))}
                className="rounded-md border border-border bg-bg px-2 py-1 text-[12px] text-ink"
              >
                <option value="all">类型：全部</option>
                {issueTypes.map((type) => (
                  <option key={type} value={type}>
                    {resolveIssueLabel(type)}
                  </option>
                ))}
              </select>
              <select
                aria-label="按章节状态筛选"
                value={filters.status}
                onChange={(event) =>
                  setFilters((prev) => ({
                    ...prev,
                    status: event.target.value as CheckupFilters['status'],
                  }))
                }
                className="rounded-md border border-border bg-bg px-2 py-1 text-[12px] text-ink"
              >
                <option value="all">状态：全部</option>
                <option value="analyzed">已分析</option>
                <option value="stale">正文已变</option>
                <option value="unanalyzed">未分析</option>
              </select>
              {hasActiveFilters(filters) ? (
                <button
                  type="button"
                  onClick={() => setFilters(DEFAULT_CHECKUP_FILTERS)}
                  className="rounded-md border border-border px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink"
                >
                  清空筛选
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {phase === 'loading' ? <p className="py-8 text-[12px] text-muted">正在生成报告…</p> : null}

          {phase === 'error' ? (
            <div className="space-y-3 py-4">
              <p className="text-[13px] leading-relaxed text-error">{error}</p>
              <button
                type="button"
                onClick={refreshReport}
                className="rounded-md border border-border px-3 py-1.5 text-[12px] text-ink hover:bg-hover"
              >
                重试
              </button>
            </div>
          ) : null}

          {phase === 'ready' && report ? (
            <div className="space-y-4">
              {refreshing ? (
                <p className="text-[12px] text-muted" aria-live="polite">
                  正在刷新报告…
                </p>
              ) : null}

              {refreshError ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-error/50 bg-bg px-3 py-2"
                >
                  <p className="text-[12px] leading-relaxed text-error">刷新失败：{refreshError}</p>
                  <button
                    type="button"
                    onClick={refreshReport}
                    className="rounded-md border border-border px-2 py-1 text-[12px] text-ink hover:bg-hover"
                  >
                    重试
                  </button>
                </div>
              ) : null}

              {emptyBook ? (
                <p className="rounded-md border border-border bg-bg px-3 py-3 text-[13px] text-muted">
                  {totalChapters === 0
                    ? '这本书还没有章节，先写一点或导入 TXT 吧。'
                    : '这本书目前没有待处理的问题。'}
                </p>
              ) : null}

              {!emptyBook ? (
                <section>
                  <h3 className="text-[12px] text-muted">
                    全书重点问题（显示 <span className="font-mono">{bookIssues.length}</span> 条）
                  </h3>
                  {bookIssues.length === 0 ? (
                    <p className="mt-2 text-[12px] text-muted">没有符合筛选条件的问题。</p>
                  ) : (
                    <ul className="mt-2 space-y-1.5">
                      {bookIssues.map((issue) =>
                        renderIssue(issue, issue.chapter_id ?? '', true),
                      )}
                    </ul>
                  )}
                </section>
              ) : null}

              {totalChapters > 0 ? (
                <section>
                  <h3 className="text-[12px] text-muted">
                    章节（显示 <span className="font-mono">{chapters.length}</span> 章）
                  </h3>
                  {chapters.length === 0 ? (
                    <p className="mt-2 text-[12px] text-muted">没有符合筛选条件的章节。</p>
                  ) : (
                  <ul className="mt-2 space-y-2">
                    {chapters.map((chapter) => (
                      <li key={chapter.chapter_id} className="rounded-md border border-border bg-bg">
                        <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                          <button
                            type="button"
                            onClick={() => {
                              onCloseRef.current()
                              jumpToText(chapter.chapter_id, 0, 0)
                            }}
                            className="min-w-0 truncate text-left font-serif text-[14px] text-ink hover:underline"
                            title={chapter.title}
                          >
                            {chapter.sort_order}. {chapter.title}
                          </button>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[11px] ${STATUS_BADGE[chapter.analysis_status]}`}
                          >
                            {ANALYSIS_STATUS_LABEL[chapter.analysis_status]}
                          </span>
                          <span className="text-[11px] text-muted">
                            {chapter.word_count} 字 · 待处理{' '}
                            <span className="font-mono text-ink">{chapter.open_issues}</span>
                          </span>
                          {chapter.open_issues > 0 ? (
                            <span className="text-[11px] text-muted">
                              高 <span className="font-mono text-error">{chapter.by_severity.high}</span> · 中{' '}
                              <span className="font-mono text-warning">{chapter.by_severity.medium}</span> · 低{' '}
                              <span className="font-mono text-ink">{chapter.by_severity.low}</span>
                            </span>
                          ) : null}
                        </div>

                        {/* 摘要只做展示，不当作正文引用，也不可点击定位 */}
                        {chapter.summary ? (
                          <div className="flex flex-wrap items-baseline gap-1.5 px-3 pb-2">
                            <p className="text-[12px] leading-relaxed text-muted">
                              {truncateSummary(chapter.summary)}
                            </p>
                            {chapter.summary_stale ? (
                              <span className="rounded border border-warning/60 px-1.5 py-0.5 text-[11px] text-warning">
                                摘要已过期
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <p className="px-3 pb-2 text-[12px] text-muted">尚无摘要</p>
                        )}

                        {chapter.analysis_status !== 'analyzed' ? (
                          <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" />
                            <p className="text-[12px] text-warning">
                              {ANALYSIS_STATUS_HINT[chapter.analysis_status]}
                            </p>
                            <button
                              type="button"
                              onClick={onStartCheckup}
                              className="ml-auto flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[12px] text-ink hover:bg-hover"
                            >
                              <Stethoscope className="h-3.5 w-3.5" />
                              去全书体检
                            </button>
                          </div>
                        ) : null}

                        {chapter.top_issues.length > 0 ? (
                          <ul className="space-y-1.5 border-t border-border px-3 py-2">
                            {chapter.top_issues.map((issue) =>
                              renderIssue(issue, chapter.chapter_id, false),
                            )}
                          </ul>
                        ) : chapter.open_issues > 0 ? (
                          <p className="border-t border-border px-3 py-2 text-[12px] text-muted">
                            {hasActiveFilters(filters) ? '当前筛选下没有匹配的问题' : '本章暂无可展示的问题'}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
                </section>
              ) : null}

              {emptyFiltered ? (
                <p className="rounded-md border border-border bg-bg px-3 py-3 text-[13px] text-muted">
                  没有符合当前筛选条件的问题或章节。
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-4 py-3">
          <p className="text-[12px] text-muted">
            {hasActiveFilters(filters) ? '筛选只影响展示，不改变分析结果' : '点击问题可跳转到正文对应位置'}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onStartCheckup}
              className="flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-[12px] text-ink hover:bg-hover"
            >
              <Stethoscope className="h-3.5 w-3.5" />
              去全书体检
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-ink px-3 py-1.5 text-[12px] text-bg hover:opacity-90"
            >
              关闭
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
