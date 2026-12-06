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
} from '../../utils/batchAnalysis'
import { formatClock, toMessage } from '../../utils/format'

const POLL_INTERVAL_MS = 1000

type Phase = 'loading' | 'load_error' | 'select' | 'running' | 'canceling' | 'finished'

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
}: {
  open: boolean
  bookId: string | null
  onClose: () => void
}) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [candidates, setCandidates] = useState<AnalysisCandidates | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [includeAnalyzed, setIncludeAnalyzed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<Job | null>(null)
  const [closeConfirm, setCloseConfirm] = useState(false)

  const dialogRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const closeConfirmRef = useRef(closeConfirm)
  closeConfirmRef.current = closeConfirm

  const reset = () => {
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
    if (!bookId) {
      setError('还没有打开的书')
      setPhase('load_error')
      return
    }
    setPhase('loading')
    setError(null)
    setCandidates(null)
    try {
      const data = await api.getAnalysisCandidates(bookId)
      setCandidates(data)
      setSelected(defaultSelectedIds(data.chapters))
      setIncludeAnalyzed(false)
      setPhase('select')
    } catch (requestError) {
      setError(toMessage(requestError))
      setPhase('load_error')
    }
  }, [bookId])

  /** 结束（完成/取消/出错）：刷新当前章 issue 与章节摘要，不再发起分析 */
  const finish = useCallback((finalJob: Job) => {
    setJob(finalJob)
    setPhase('finished')
    const currentChapterId = useBookStore.getState().chapter?.id
    if (currentChapterId) void useIssueStore.getState().loadIssues(currentChapterId)
    void useBookStore.getState().refreshChapters()
  }, [])

  useEffect(() => {
    if (!open) return
    reset()
    void loadCandidates()
  }, [open, loadCandidates])

  // 轮询批量任务
  useEffect(() => {
    if (!open || !jobId || (phase !== 'running' && phase !== 'canceling')) return
    let cancelled = false
    let timer: number | null = null

    const tick = async () => {
      try {
        const next = await api.getJob(jobId)
        if (cancelled) return
        setJob(next)
        if (isJobFinished(next.status)) {
          finish(next)
          return
        }
      } catch (requestError) {
        if (cancelled) return
        setError(toMessage(requestError))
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

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (closeConfirmRef.current) {
        setCloseConfirm(false)
        return
      }
      const current = phaseRef.current
      if (current === 'running' || current === 'canceling') {
        setCloseConfirm(true)
        return
      }
      reset()
      onCloseRef.current()
    }
    window.addEventListener('keydown', handleKeyDown)
    dialogRef.current?.focus()
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      // 焦点回到触发按钮
      previous?.focus()
    }
  }, [open])

  const requestClose = () => {
    if (phase === 'running' || phase === 'canceling') {
      setCloseConfirm(true)
      return
    }
    reset()
    onCloseRef.current()
  }

  const toggleInclude = (next: boolean) => {
    setIncludeAnalyzed(next)
    if (next || !candidates) return
    // 关掉「包含已分析」时，把已分析且未变化的章节取消勾选
    const changed = new Set(
      candidates.chapters.filter((chapter) => chapter.content_changed).map((chapter) => chapter.id),
    )
    setSelected((prev) => new Set([...prev].filter((id) => changed.has(id))))
  }

  const selectAll = () => {
    if (!candidates) return
    setSelected(
      new Set(
        candidates.chapters
          .filter((chapter) => isSelectable(chapter, includeAnalyzed))
          .map((chapter) => chapter.id),
      ),
    )
  }

  const toggleChapter = (chapterId: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(chapterId)) next.delete(chapterId)
      else next.add(chapterId)
      return next
    })
  }

  const handleStart = async () => {
    if (!bookId || !candidates) return
    const chapterIds = candidates.chapters
      .filter((chapter) => selected.has(chapter.id) && isSelectable(chapter, includeAnalyzed))
      .map((chapter) => chapter.id)
    if (chapterIds.length === 0) {
      setError('请至少选择一章再开始')
      return
    }
    setError(null)
    try {
      const created = await api.startBatchAnalysis(bookId, {
        chapter_ids: chapterIds,
        include_analyzed: includeAnalyzed,
      })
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
      setError(toMessage(requestError))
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
        if (isJobFinished(next.status)) finish(next)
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
  const running = phase === 'running' || phase === 'canceling'
  const analyzedCount = candidates?.chapters.filter((chapter) => chapter.content_changed).length ?? 0

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="book-checkup-title"
        tabIndex={-1}
        className="flex max-h-[85vh] w-full max-w-[560px] flex-col rounded-lg border border-border bg-panel shadow-panel outline-none"
      >
        <header className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
          <h2 id="book-checkup-title" className="text-[14px] text-ink">
            全书体检
          </h2>
          <button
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
                全书 {candidates.total} 章 · 正文有变化 {analyzedCount} 章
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
                        onChange={(event) => toggleInclude(event.target.checked)}
                      />
                      包含已分析章节
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={selectAll}
                        className="rounded-md border border-border px-2 py-1 text-[12px] text-ink hover:bg-hover"
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelected(new Set())}
                        className="rounded-md border border-border px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink"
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
                              selectable ? 'cursor-pointer hover:bg-hover' : 'cursor-not-allowed opacity-60'
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              checked={selected.has(chapter.id)}
                              disabled={!selectable}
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

          {running && progress ? (
            <div className="space-y-3">
              <div className="flex items-baseline justify-between text-[12px] text-muted">
                <span>{phase === 'canceling' ? '取消中…' : '分析中…'}</span>
                <span className="font-mono text-ink">{percent}%</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-border">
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
            <div className="space-y-3">
              <p className="flex items-center gap-1.5 text-[13px] text-ink">
                {cancelled ? (
                  <>
                    <AlertTriangle className="h-4 w-4 text-warning" />
                    已取消，以下是已完成部分
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-ink" />
                    体检完成
                  </>
                )}
              </p>
              <p className="text-[12px] text-muted">
                完成 <span className="font-mono text-ink">{result?.completed ?? progress?.completed ?? 0}</span> ·
                失败{' '}
                <span className={(result?.failed ?? 0) > 0 ? 'font-mono text-error' : 'font-mono text-ink'}>
                  {result?.failed ?? progress?.failed ?? 0}
                </span>{' '}
                · 发现问题 <span className="font-mono text-ink">{result?.issues_found ?? 0}</span> · 耗时{' '}
                <span className="font-mono text-ink">{result?.elapsed_seconds ?? 0}</span> 秒
              </p>
              {job?.message ? <p className="text-[12px] text-warning">{job.message}</p> : null}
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
            <p className="text-[12px] leading-relaxed text-error">{error ?? '任务状态读取失败'}</p>
          ) : null}
        </div>

        <footer className="shrink-0 border-t border-border px-4 py-3">
          {closeConfirm ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12px] leading-relaxed text-warning">
                任务仍在运行，关闭对话框不会停止后台任务。确定关闭？
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCloseConfirm(false)}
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
              {phase === 'select' ? (
                <p className="text-[12px] text-muted">
                  已选 <span className="font-mono text-ink">{selected.size}</span> 章 · 预计 LLM 调用约{' '}
                  <span className="font-mono text-ink">{estimateCalls(selected.size)}</span> 次
                </p>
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
                      disabled={selected.size === 0}
                      className="rounded-md bg-ink px-3 py-1.5 text-[12px] text-bg hover:opacity-90 disabled:opacity-40"
                    >
                      开始分析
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
