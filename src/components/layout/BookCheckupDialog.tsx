/**
 * 全书体检对话框：拉候选 → 选章 → 批量分析 → 进度/取消 → 汇总。
 * 批量完成后只刷新当前章 issue 与章节摘要，不触发额外的单章分析。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, X } from 'lucide-react'
import { api } from '../../services/api'
import { useBookStore } from '../../store/useBookStore'
import { useIssueStore } from '../../store/useIssueStore'
import type { AnalysisCandidates, Job } from '../../types/api'
import {
  defaultSelectedIds,
  estimateCalls,
  isJobFinished,
  isSelectable,
  progressPercent,
  selectedChapterIds,
} from '../../utils/batchAnalysis'
import { formatClock, toMessage } from '../../utils/format'
import { useDialogFocus } from '../common/useDialogFocus'

const POLL_INTERVAL_MS = 1000
/** 轮询偶发网络失败时先重试，避免一次抖动就把进行中的任务判死 */
const POLL_MAX_RETRIES = 3
const JOB_STORAGE_PREFIX = 'mojian.checkup.job.'

type Phase = 'loading' | 'load_error' | 'select' | 'running' | 'canceling' | 'finished'

function jobStorageKey(bookId: string): string {
  return `${JOB_STORAGE_PREFIX}${bookId}`
}

/** 关闭对话框后台任务仍在跑：按书记住 job_id，重新打开或刷新页面后继续展示 */
function readStoredJobId(bookId: string): string | null {
  try {
    return window.sessionStorage.getItem(jobStorageKey(bookId))
  } catch {
    return null
  }
}

function storeJobId(bookId: string, jobId: string): void {
  try {
    window.sessionStorage.setItem(jobStorageKey(bookId), jobId)
  } catch {
    // 隐私模式或存储被禁用时只是失去恢复能力
  }
}

function clearStoredJobId(bookId: string | null, jobId?: string): void {
  if (!bookId) return
  try {
    const key = jobStorageKey(bookId)
    // 传了 jobId 时只在仍是同一个任务时才清除，避免误删新任务的记录
    if (jobId && window.sessionStorage.getItem(key) !== jobId) return
    window.sessionStorage.removeItem(key)
  } catch {
    // 忽略存储异常
  }
}

function formatAnalyzedAt(iso: string | null): string {
  if (!iso) return '未分析'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '已分析'
  return `${date.getMonth() + 1}/${date.getDate()} ${formatClock(iso)}`
}

export function BookCheckupDialog({
  open,
  bookId,
  onClose,
  onOpenReport,
}: {
  open: boolean
  bookId: string | null
  onClose: () => void
  /** 关闭体检对话框并打开体检报告 */
  onOpenReport?: () => void
}) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [candidates, setCandidates] = useState<AnalysisCandidates | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [includeAnalyzed, setIncludeAnalyzed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<Job | null>(null)
  const [closeConfirm, setCloseConfirm] = useState(false)
  const [starting, setStarting] = useState(false)

  const dialogRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const continueButtonRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const openRef = useRef(open)
  openRef.current = open
  /** 同步防抖：避免连点「开始分析」创建两个批量任务 */
  const startingRef = useRef(false)
  /** 候选请求竞态：只采纳最后一次加载的结果 */
  const loadTokenRef = useRef(0)
  /** 每次开合对话框递增，用于丢弃关闭前发出的启动响应 */
  const openEpochRef = useRef(0)

  const reset = () => {
    loadTokenRef.current += 1
    startingRef.current = false
    setStarting(false)
    setPhase('loading')
    setCandidates(null)
    setSelected(new Set())
    setIncludeAnalyzed(false)
    setError(null)
    setJobId(null)
    setJob(null)
    setCloseConfirm(false)
  }

  const loadCandidates = useCallback(async () => {
    const token = ++loadTokenRef.current
    if (!bookId) {
      setError('还没有打开的书')
      setPhase('load_error')
      return
    }
    // 显式重新读取候选意味着放弃之前的任务恢复入口
    clearStoredJobId(bookId)
    setPhase('loading')
    setError(null)
    setCandidates(null)
    setJobId(null)
    setJob(null)
    try {
      const data = await api.getAnalysisCandidates(bookId)
      if (token !== loadTokenRef.current) return
      setCandidates(data)
      setSelected(defaultSelectedIds(data.chapters))
      setIncludeAnalyzed(false)
      setPhase('select')
    } catch (requestError) {
      if (token !== loadTokenRef.current) return
      setError(toMessage(requestError))
      setPhase('load_error')
    }
  }, [bookId])

  /** 结束（完成/取消/出错）：刷新当前章 issue 与章节摘要，不再发起分析 */
  const finish = useCallback(
    (finalJob: Job, finishedJobId: string) => {
      clearStoredJobId(bookId, finishedJobId)
      setJob(finalJob)
      setPhase('finished')
      const currentChapterId = useBookStore.getState().chapter?.id
      if (currentChapterId) void useIssueStore.getState().loadIssues(currentChapterId)
      void useBookStore.getState().refreshChapters()
    },
    [bookId],
  )

  useEffect(() => {
    openEpochRef.current += 1
    if (!open) {
      loadTokenRef.current += 1
      return
    }
    reset()
    const storedJobId = bookId ? readStoredJobId(bookId) : null
    if (storedJobId) {
      // 后台还有批量任务：直接恢复轮询，不必重新拉候选
      setJobId(storedJobId)
      setPhase('running')
    } else {
      void loadCandidates()
    }
    return () => {
      loadTokenRef.current += 1
    }
  }, [open, bookId, loadCandidates])

  // 轮询批量任务
  useEffect(() => {
    if (!open || !jobId || (phase !== 'running' && phase !== 'canceling')) return
    let cancelled = false
    let timer: number | null = null
    let failedAttempts = 0

    const tick = async () => {
      try {
        const next = await api.getJob(jobId)
        if (cancelled) return
        failedAttempts = 0
        setError(null)
        setJob(next)
        if (isJobFinished(next.status)) {
          finish(next, jobId)
          return
        }
      } catch (requestError) {
        if (cancelled) return
        failedAttempts += 1
        if (failedAttempts < POLL_MAX_RETRIES) {
          timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS)
          return
        }
        // 连续失败：保留 jobId 与存储记录，界面提供「重试读取」
        setError(toMessage(requestError))
        setJob(null)
        setPhase('finished')
        return
      }
      timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS)
    }

    void tick()
    return () => {
      cancelled = true
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [open, jobId, phase, finish])

  useDialogFocus(open, dialogRef, () => {
    if (closeConfirm) {
      setCloseConfirm(false)
      closeButtonRef.current?.focus()
      return
    }
    if (phase === 'running' || phase === 'canceling' || starting) {
      setCloseConfirm(true)
      return
    }
    reset()
    onCloseRef.current()
  })

  // 关闭确认出现时把焦点移到「继续等待」，避免键盘用户停在已隐藏的关闭按钮上
  useEffect(() => {
    if (open && closeConfirm) continueButtonRef.current?.focus()
  }, [open, closeConfirm])

  const requestClose = () => {
    if (phase === 'running' || phase === 'canceling' || starting) {
      setCloseConfirm(true)
      return
    }
    reset()
    onCloseRef.current()
  }

  const toggleInclude = (next: boolean) => {
    if (starting) return
    setIncludeAnalyzed(next)
    if (next || !candidates) return
    // 关掉「包含已分析」时，把已分析且未变化的章节取消勾选
    const changed = new Set(
      candidates.chapters.filter((chapter) => chapter.content_changed).map((chapter) => chapter.id),
    )
    setSelected((prev) => new Set([...prev].filter((id) => changed.has(id))))
  }

  const selectAll = () => {
    if (starting || !candidates) return
    setSelected(
      new Set(
        candidates.chapters
          .filter((chapter) => isSelectable(chapter, includeAnalyzed))
          .map((chapter) => chapter.id),
      ),
    )
  }

  const toggleChapter = (chapterId: string) => {
    if (starting) return
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(chapterId)) next.delete(chapterId)
      else next.add(chapterId)
      return next
    })
  }

  const handleStart = async () => {
    if (!bookId || !candidates || startingRef.current) return
    const chapterIds = selectedChapterIds(candidates.chapters, selected, includeAnalyzed)
    if (chapterIds.length === 0) {
      setError('请至少选择一章再开始')
      return
    }
    const epoch = openEpochRef.current
    startingRef.current = true
    setStarting(true)
    setError(null)
    try {
      const created = await api.startBatchAnalysis(bookId, {
        chapter_ids: chapterIds,
        include_analyzed: includeAnalyzed,
      })
      storeJobId(bookId, created.job_id)
      // 关闭或重开过对话框：任务已在后台创建，留给下次打开恢复
      if (!openRef.current || epoch !== openEpochRef.current) return
      setJobId(created.job_id)
      setJob({
        status: 'pending',
        progress: {
          total: created.total,
          completed: 0,
          failed: 0,
          current_chapter_id: null,
          current_chapter_title: null,
          issues_found: 0,
        },
      })
      setPhase('running')
    } catch (requestError) {
      // 400/409 直接展示后端 detail，保留选择允许重试
      if (!openRef.current || epoch !== openEpochRef.current) return
      setError(toMessage(requestError))
    } finally {
      startingRef.current = false
      if (epoch === openEpochRef.current) setStarting(false)
    }
  }

  const handleCancel = async () => {
    if (!jobId) return
    setError(null)
    try {
      await api.cancelJob(jobId)
      setPhase('canceling')
    } catch (requestError) {
      // 可能任务刚好结束：再取一次状态，结束就进汇总
      setError(toMessage(requestError))
      try {
        const next = await api.getJob(jobId)
        if (isJobFinished(next.status)) {
          setError(null)
          finish(next, jobId)
        }
      } catch {
        // 忽略二次查询失败，保留原错误
      }
    }
  }

  if (!open) return null

  const progress = job?.progress
  const percent = progress ? progressPercent(progress) : 0
  const result = job?.result ?? null
  const finished = phase === 'finished'
  const cancelled = job?.status === 'canceled'
  const failed = job?.status === 'error'
  const failedChapters = result?.failed ?? progress?.failed ?? 0
  const partialFailure = !failed && !cancelled && failedChapters > 0
  const running = phase === 'running' || phase === 'canceling'
  const busy = running || starting
  const changedCount = candidates?.candidates ?? 0
  const selectableSelectedCount = candidates
    ? selectedChapterIds(candidates.chapters, selected, includeAnalyzed).length
    : 0
  const selectableCount = candidates
    ? candidates.chapters.filter((chapter) => isSelectable(chapter, includeAnalyzed)).length
    : 0

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-busy={busy}
        aria-labelledby="book-checkup-title"
        tabIndex={-1}
        className="flex max-h-[85vh] w-full max-w-[560px] flex-col rounded-lg border border-border bg-panel shadow-panel outline-none"
      >
        <header className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
          <h2 id="book-checkup-title" className="text-[14px] text-ink">
            全书体检
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            title="关闭"
            aria-label="关闭"
            onClick={requestClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {phase === 'loading' ? <p className="py-6 text-[12px] text-muted">正在读取章节状态…</p> : null}

          {phase === 'load_error' ? (
            <div className="space-y-3">
              <p className="text-[12px] leading-relaxed text-error">{error}</p>
              <button
                type="button"
                onClick={() => void loadCandidates()}
                className="rounded-md border border-border px-2 py-1 text-[12px] text-ink hover:bg-hover"
              >
                重试
              </button>
            </div>
          ) : null}

          {phase === 'select' && candidates ? (
            <div className="space-y-3">
              <p className="text-[12px] text-muted">
                全书 {candidates.total} 章 · 正文有变化 {changedCount} 章
              </p>

              {candidates.total === 0 ? (
                <p className="text-[13px] text-muted">这本书还没有章节，先写一点或导入 TXT 吧。</p>
              ) : (
                <>
                  {candidates.candidates === 0 && !includeAnalyzed ? (
                    <p className="rounded-md border border-border bg-bg px-3 py-2 text-[12px] leading-relaxed text-muted">
                      所有章节都已分析且正文未变化。想重跑的话，打开下面的「包含已分析章节」再选。
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-1.5 text-[12px] text-ink">
                      <input
                        type="checkbox"
                        checked={includeAnalyzed}
                        disabled={starting}
                        onChange={(event) => toggleInclude(event.target.checked)}
                      />
                      包含已分析章节
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={selectAll}
                        disabled={starting || selectableCount === 0}
                        title={selectableCount === 0 ? '当前没有可分析的章节' : undefined}
                        className="rounded-md border border-border px-2 py-1 text-[12px] text-ink hover:bg-hover disabled:opacity-40"
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelected(new Set())}
                        disabled={starting || selected.size === 0}
                        title={selected.size === 0 ? '还没有选中章节' : undefined}
                        className="rounded-md border border-border px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40"
                      >
                        全不选
                      </button>
                    </div>
                  </div>

                  <ul className="max-h-[260px] space-y-1 overflow-y-auto rounded-md border border-border bg-bg p-2">
                    {candidates.chapters.map((chapter) => {
                      const selectable = isSelectable(chapter, includeAnalyzed)
                      return (
                        <li key={chapter.id}>
                          <label
                            className={`flex items-start gap-2 rounded px-1 py-1 ${
                              selectable && !starting
                                ? 'cursor-pointer hover:bg-hover'
                                : 'cursor-not-allowed opacity-60'
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              checked={selected.has(chapter.id)}
                              disabled={!selectable || starting}
                              onChange={() => toggleChapter(chapter.id)}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[12px] text-ink">
                                {chapter.sort_order}. {chapter.title || '未命名章节'}
                              </span>
                              <span className="block text-[11px] text-muted">
                                {chapter.word_count} 字 · {formatAnalyzedAt(chapter.analyzed_at)}
                                {chapter.content_changed && chapter.analyzed_at ? (
                                  <span className="ml-1 text-warning">正文有变化</span>
                                ) : null}
                                {!chapter.analyzed_at ? <span className="ml-1 text-warning">未分析</span> : null}
                              </span>
                            </span>
                          </label>
                        </li>
                      )
                    })}
                  </ul>

                  {error ? <p className="text-[12px] leading-relaxed text-error">{error}</p> : null}
                </>
              )}
            </div>
          ) : null}

          {running && !progress ? (
            <p className="flex items-center gap-1.5 py-6 text-[12px] text-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在恢复任务状态…
            </p>
          ) : null}

          {running && progress ? (
            <div className="space-y-3" aria-live="polite">
              <div className="flex items-baseline justify-between text-[12px] text-muted">
                <span>{phase === 'canceling' ? '取消中…' : '分析中…'}</span>
                <span className="font-mono text-ink">{percent}%</span>
              </div>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-label="全书体检进度"
                className="h-1.5 overflow-hidden rounded-full bg-border"
              >
                <div className="h-full rounded-full bg-ink transition-all" style={{ width: `${percent}%` }} />
              </div>
              <p className="text-[12px] text-muted">
                当前章节：
                <span className="text-ink">{progress.current_chapter_title || '准备中'}</span>
              </p>
              <p className="text-[12px] text-muted">
                已完成 <span className="font-mono text-ink">{progress.completed}</span> /{' '}
                <span className="font-mono text-ink">{progress.total}</span> · 已发现问题{' '}
                <span className="font-mono text-ink">{progress.issues_found}</span> · 失败{' '}
                <span className={progress.failed > 0 ? 'font-mono text-error' : 'font-mono text-ink'}>
                  {progress.failed}
                </span>
              </p>
              {phase === 'canceling' ? (
                <p className="text-[12px] leading-relaxed text-warning">
                  已请求取消，会在当前章节结束后停止，已完成部分会保留。
                </p>
              ) : null}
              {job?.message ? <p className="text-[12px] text-muted">{job.message}</p> : null}
              {error ? <p className="text-[12px] leading-relaxed text-error">{error}</p> : null}
            </div>
          ) : null}

          {finished && job ? (
            <div className="space-y-3" aria-live="polite">
              <p
                className={`flex items-center gap-1.5 text-[13px] ${
                  failed ? 'text-error' : partialFailure ? 'text-warning' : 'text-ink'
                }`}
              >
                {cancelled ? (
                  <>
                    <AlertTriangle className="h-4 w-4 text-warning" />
                    <span className="text-ink">已取消，以下是已完成部分</span>
                  </>
                ) : failed ? (
                  <>
                    <AlertTriangle className="h-4 w-4 text-error" />
                    体检失败
                  </>
                ) : partialFailure ? (
                  <>
                    <AlertTriangle className="h-4 w-4 text-warning" />
                    体检完成，但有 {failedChapters} 章失败
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-ink" />
                    体检完成
                  </>
                )}
              </p>
              {failed ? (
                <p className="text-[12px] text-muted">
                  已处理{' '}
                  <span className="font-mono text-ink">
                    {progress?.completed ?? result?.completed ?? 0} / {progress?.total ?? result?.total ?? 0}
                  </span>{' '}
                  章 · 失败{' '}
                  <span
                    className={
                      (progress?.failed ?? result?.failed ?? 0) > 0
                        ? 'font-mono text-error'
                        : 'font-mono text-ink'
                    }
                  >
                    {progress?.failed ?? result?.failed ?? 0}
                  </span>{' '}
                  · 已发现问题{' '}
                  <span className="font-mono text-ink">{progress?.issues_found ?? result?.issues_found ?? 0}</span>
                </p>
              ) : (
                <p className="text-[12px] text-muted">
                  完成 <span className="font-mono text-ink">{result?.completed ?? progress?.completed ?? 0}</span> ·
                  失败{' '}
                  <span className={(result?.failed ?? 0) > 0 ? 'font-mono text-error' : 'font-mono text-ink'}>
                    {result?.failed ?? progress?.failed ?? 0}
                  </span>{' '}
                  · 发现问题 <span className="font-mono text-ink">{result?.issues_found ?? 0}</span> · 耗时{' '}
                  <span className="font-mono text-ink">{result?.elapsed_seconds ?? 0}</span> 秒
                </p>
              )}
              {job.message && job.status !== 'done' ? (
                <p className={`text-[12px] leading-relaxed ${failed ? 'text-error' : 'text-warning'}`}>
                  {job.message}
                </p>
              ) : null}
              {result && result.failures.length > 0 ? (
                <div>
                  <p className="text-[12px] text-muted">失败章节</p>
                  <ul className="mt-1 space-y-1 rounded-md border border-border bg-bg px-3 py-2">
                    {result.failures.map((failure) => (
                      <li key={`${failure.chapter_id}-${failure.title}`} className="text-[12px] leading-relaxed">
                        <span className="text-ink">{failure.title || `章节 ${failure.chapter_id}`}</span>
                        <p className="text-error">{failure.error || '未知错误'}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {error ? <p className="text-[12px] leading-relaxed text-error">{error}</p> : null}
            </div>
          ) : null}

          {finished && !job ? (
            <div className="space-y-3" role="alert">
              <p className="text-[12px] leading-relaxed text-error">{error ?? '任务状态读取失败'}</p>
              <p className="text-[12px] leading-relaxed text-muted">
                后台任务可能仍在运行，可以重试读取；也可以稍后重新打开对话框继续查看。
              </p>
              {jobId ? (
                <button
                  type="button"
                  onClick={() => {
                    setError(null)
                    setPhase('running')
                  }}
                  className="rounded-md border border-border px-2 py-1 text-[12px] text-ink hover:bg-hover"
                >
                  重试读取任务状态
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <footer className="shrink-0 border-t border-border px-4 py-3">
          {closeConfirm ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12px] leading-relaxed text-warning">
                {starting
                  ? '任务正在启动，关闭后仍会在后台运行。确定关闭？'
                  : phase === 'running' || phase === 'canceling'
                    ? '任务仍在运行，关闭对话框不会停止后台任务。确定关闭？'
                    : '确定关闭对话框？'}
              </p>
              <div className="flex items-center gap-2">
                <button
                  ref={continueButtonRef}
                  type="button"
                  onClick={() => {
                    setCloseConfirm(false)
                    closeButtonRef.current?.focus()
                  }}
                  className="rounded-md border border-border px-3 py-1.5 text-[12px] text-ink hover:bg-hover"
                >
                  继续等待
                </button>
                <button
                  type="button"
                  onClick={() => {
                    reset()
                    onCloseRef.current()
                  }}
                  className="rounded-md border border-error px-3 py-1.5 text-[12px] text-error hover:bg-hover"
                >
                  仍然关闭
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {starting ? (
                <p className="flex items-center gap-1.5 text-[12px] text-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  正在启动批量任务
                </p>
              ) : phase === 'select' ? (
                selectableCount === 0 ? (
                  <p className="text-[12px] text-muted">
                    {includeAnalyzed ? '没有可分析的章节' : '没有可分析的章节，打开「包含已分析章节」后可重跑'}
                  </p>
                ) : (
                  <p className="text-[12px] text-muted">
                    已选 <span className="font-mono text-ink">{selectableSelectedCount}</span> /{' '}
                    <span className="font-mono text-ink">{selectableCount}</span> 章 · 预计 LLM 调用约{' '}
                    <span className="font-mono text-ink">{estimateCalls(selectableSelectedCount)}</span> 次
                  </p>
                )
              ) : running ? (
                <p className="flex items-center gap-1.5 text-[12px] text-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  批量任务运行中
                </p>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2">
                {phase === 'select' ? (
                  <>
                    <button
                      type="button"
                      onClick={requestClose}
                      className="rounded-md border border-border px-3 py-1.5 text-[12px] text-muted hover:bg-hover hover:text-ink"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleStart()}
                      disabled={selectableSelectedCount === 0 || starting}
                      className="rounded-md bg-ink px-3 py-1.5 text-[12px] text-bg hover:opacity-90 disabled:opacity-40"
                    >
                      {starting ? '正在启动…' : '开始分析'}
                    </button>
                  </>
                ) : null}

                {running ? (
                  <>
                    <button
                      type="button"
                      onClick={requestClose}
                      className="rounded-md border border-border px-3 py-1.5 text-[12px] text-muted hover:bg-hover hover:text-ink"
                    >
                      关闭
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCancel()}
                      disabled={phase === 'canceling'}
                      className="rounded-md border border-border px-3 py-1.5 text-[12px] text-ink hover:bg-hover disabled:opacity-40"
                    >
                      {phase === 'canceling' ? '取消中…' : '取消任务'}
                    </button>
                  </>
                ) : null}

                {finished ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void loadCandidates()}
                      className="rounded-md border border-border px-3 py-1.5 text-[12px] text-ink hover:bg-hover"
                    >
                      再体检一次
                    </button>
                    {onOpenReport ? (
                      <button
                        type="button"
                        onClick={() => {
                          reset()
                          onOpenReport()
                        }}
                        className="rounded-md border border-border px-3 py-1.5 text-[12px] text-ink hover:bg-hover"
                      >
                        查看报告
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={requestClose}
                      className="rounded-md bg-ink px-3 py-1.5 text-[12px] text-bg hover:opacity-90"
                    >
                      完成
                    </button>
                  </>
                ) : null}

                {phase === 'load_error' ? (
                  <button
                    type="button"
                    onClick={requestClose}
                    className="rounded-md border border-border px-3 py-1.5 text-[12px] text-ink hover:bg-hover"
                  >
                    关闭
                  </button>
                ) : null}
              </div>
            </div>
          )}
        </footer>
      </div>
    </div>
  )
}
