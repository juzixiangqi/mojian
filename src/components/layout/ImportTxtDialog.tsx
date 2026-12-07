/**
 * TXT 导入对话框：选文件 → 预览（编码/字数/可编辑书名/拆章）→ 分批导入（进度/续跑）→ 打开新书。
 * 长篇小说走后台导入任务：关闭对话框后任务继续，重新打开按 sessionStorage 恢复进度。
 */
import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent } from 'react'
import { FileText, Loader2, Upload, X } from 'lucide-react'
import { api } from '../../services/api'
import { useBookStore } from '../../store/useBookStore'
import type { ImportJob, ImportPreview, ImportResult } from '../../types/api'
import { toMessage } from '../../utils/format'

type Phase =
  | 'idle'
  | 'previewing'
  | 'preview'
  | 'importing'
  | 'import_error'
  | 'poll_error'
  | 'done'

const ENCODING_OPTIONS = [
  { value: '', label: '自动识别' },
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'gb18030', label: 'GB18030' },
]

const INDEX_STATUS_TEXT: Record<string, string> = {
  fts_only: '全文检索索引已建立，向量索引会在首次保存正文或重新分析时补齐。',
}

/** 章节预览只渲染前 N 条，避免 1000+ 章的列表拖慢对话框 */
const PREVIEW_LIMIT = 200
const POLL_INTERVAL_MS = 800
const POLL_MAX_RETRIES = 3
const IMPORT_JOB_STORAGE_KEY = 'mojian.import.job'

function indexStatusText(status: string): string {
  return INDEX_STATUS_TEXT[status] ?? `索引状态：${status || '未知'}`
}

function readStoredJobId(): string | null {
  try {
    return window.sessionStorage.getItem(IMPORT_JOB_STORAGE_KEY)
  } catch {
    return null
  }
}

function storeJobId(jobId: string): void {
  try {
    window.sessionStorage.setItem(IMPORT_JOB_STORAGE_KEY, jobId)
  } catch {
    // 隐私模式或存储被禁用时只是失去恢复能力
  }
}

function clearStoredJobId(): void {
  try {
    window.sessionStorage.removeItem(IMPORT_JOB_STORAGE_KEY)
  } catch {
    // 忽略存储异常
  }
}

function jobPercent(job: ImportJob | null): number {
  if (!job || job.progress.total <= 0) return 0
  const settled = Math.min(
    job.progress.total,
    job.progress.completed + job.progress.failed,
  )
  return Math.max(0, Math.min(100, Math.round((settled / job.progress.total) * 100)))
}

export function ImportTxtDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [title, setTitle] = useState('')
  const [split, setSplit] = useState<'auto' | 'single'>('auto')
  const [encoding, setEncoding] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [dragging, setDragging] = useState(false)
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<ImportJob | null>(null)

  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  /** 避免父组件每次渲染都重建监听 */
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const openRef = useRef(open)
  openRef.current = open

  const reset = () => {
    setFile(null)
    setPhase('idle')
    setPreview(null)
    setTitle('')
    setSplit('auto')
    setEncoding('')
    setError(null)
    setResult(null)
    setDragging(false)
    setJobId(null)
    setJob(null)
  }

  const busy = phase === 'importing' || phase === 'previewing' || phase === 'poll_error'

  const close = () => {
    // 导入任务在后台继续：保留 sessionStorage 记录，下次打开恢复进度。
    if (phase !== 'importing' && phase !== 'poll_error') {
      reset()
      if (phase === 'done' || phase === 'import_error') clearStoredJobId()
    }
    onCloseRef.current()
  }

  useEffect(() => {
    if (!open) return
    resumeStoredJob()
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close()
    }
    window.addEventListener('keydown', handleKeyDown)
    dialogRef.current?.focus()
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      // 关闭后焦点回到触发按钮
      previous?.focus()
    }
    // 只在开合变化时执行；close 使用 ref 读取最新阶段
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // 轮询后台导入任务
  useEffect(() => {
    if (!open || !jobId || phase !== 'importing') return
    let cancelled = false
    let timer: number | null = null
    let failedAttempts = 0

    const tick = async () => {
      try {
        const next = await api.getImportJob(jobId)
        if (cancelled) return
        failedAttempts = 0
        setError(null)
        setJob(next)
        if (next.status === 'done' && next.result) {
          clearStoredJobId()
          setResult(next.result)
          setPhase('done')
          await useBookStore.getState().refreshBooks(next.result.book_id)
          return
        }
        if (next.status === 'error' || next.status === 'canceled') {
          setError(
            next.message ||
              (next.status === 'canceled' ? '导入已取消，可继续或重新导入。' : '导入失败'),
          )
          setPhase('import_error')
          return
        }
      } catch (requestError) {
        if (cancelled) return
        failedAttempts += 1
        if (failedAttempts < POLL_MAX_RETRIES) {
          timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS)
          return
        }
        setError(toMessage(requestError))
        setPhase('poll_error')
        return
      }
      timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS)
    }

    void tick()
    return () => {
      cancelled = true
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [open, jobId, phase])

  function resumeStoredJob() {
    const storedJobId = readStoredJobId()
    if (!storedJobId) {
      reset()
      return
    }
    setFile(null)
    setPreview(null)
    setResult(null)
    setError(null)
    setJobId(storedJobId)
    setJob(null)
    setPhase('importing')
  }

  const runPreview = async (target: File, overrideEncoding?: string) => {
    setPhase('previewing')
    setError(null)
    setPreview(null)
    setResult(null)
    try {
      const data = await api.previewImport(target, overrideEncoding ? { encoding: overrideEncoding } : undefined)
      setPreview(data)
      setTitle(data.suggested_title)
      setEncoding(overrideEncoding ?? '')
      setPhase('preview')
    } catch (requestError) {
      setError(toMessage(requestError))
      setPhase('idle')
    }
  }

  const pickFile = (target: File | null | undefined) => {
    if (!target) return
    setFile(target)
    void runPreview(target)
  }

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    pickFile(event.target.files?.[0])
    event.target.value = ''
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    pickFile(event.dataTransfer.files?.[0])
  }

  const handleImport = async () => {
    if (!file) return
    setPhase('importing')
    setError(null)
    setJob(null)
    setResult(null)
    try {
      const started = await api.startImportJob(file, {
        title: title.trim() || undefined,
        split,
        encoding: encoding || undefined,
      })
      storeJobId(started.job_id)
      setJobId(started.job_id)
      setJob({
        status: 'pending',
        progress: {
          total: started.total,
          completed: 0,
          failed: 0,
          current_chapter_id: null,
          current_chapter_title: null,
          issues_found: 0,
        },
        message: '排队中',
      })
    } catch (requestError) {
      setError(toMessage(requestError))
      setPhase('preview')
    }
  }

  const handleResume = async () => {
    if (!jobId) return
    setPhase('importing')
    setError(null)
    try {
      await api.resumeJob(jobId)
    } catch (requestError) {
      // 后台可能已自动恢复（409 无需续跑），改为轮询确认最新状态。
      setError(toMessage(requestError))
    }
  }

  const handleRetryImport = () => {
    clearStoredJobId()
    setJobId(null)
    setJob(null)
    setError(null)
    if (file && preview) {
      setPhase('preview')
    } else {
      reset()
    }
  }

  if (!open) return null

  const percent = jobPercent(job)
  const importing = phase === 'importing'
  const importFailed = phase === 'import_error'
  const pollFailed = phase === 'poll_error'
  const previewChapters = preview?.chapters.slice(0, PREVIEW_LIMIT) ?? []

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-txt-title"
        tabIndex={-1}
        className="flex max-h-[85vh] w-full max-w-[560px] flex-col rounded-lg border border-border bg-panel shadow-panel outline-none"
      >
        <header className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
          <h2 id="import-txt-title" className="text-[14px] text-ink">
            导入 TXT
          </h2>
          <button
            type="button"
            title="关闭"
            aria-label="关闭"
            onClick={close}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {phase === 'done' && result ? (
            <div className="space-y-3">
              <p className="text-[13px] text-ink">
                已导入 {result.chapters_created} 章 · 共 {result.total_chars} 字
              </p>
              <p className="text-[12px] leading-relaxed text-muted">{indexStatusText(result.index_status)}</p>
              {result.warnings.length > 0 ? (
                <ul className="space-y-1 rounded-md border border-border bg-bg px-3 py-2">
                  {result.warnings.map((warning) => (
                    <li key={warning} className="text-[12px] leading-relaxed text-warning">
                      {warning}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="text-[12px] text-muted">新书已经加入书籍列表，并打开了第一章。</p>
            </div>
          ) : importing || importFailed || pollFailed ? (
            <div className="space-y-3" aria-live="polite">
              <div className="flex items-baseline justify-between text-[12px] text-muted">
                <span>
                  {importFailed ? '导入中断' : pollFailed ? '读取进度中断' : '正在导入…'}
                </span>
                <span className="font-mono text-ink">{percent}%</span>
              </div>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-label="TXT 导入进度"
                className="h-1.5 overflow-hidden rounded-full bg-border"
              >
                <div className="h-full rounded-full bg-ink transition-all" style={{ width: `${percent}%` }} />
              </div>
              {job ? (
                <p className="text-[12px] text-muted">
                  已导入 <span className="font-mono text-ink">{job.progress.completed}</span> /{' '}
                  <span className="font-mono text-ink">{job.progress.total}</span> 章
                  {job.progress.current_chapter_title ? (
                    <>
                      {' '}· 当前：<span className="text-ink">{job.progress.current_chapter_title}</span>
                    </>
                  ) : null}
                </p>
              ) : (
                <p className="flex items-center gap-1.5 text-[12px] text-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  正在读取导入任务…
                </p>
              )}
              {job?.message ? <p className="text-[12px] text-muted">{job.message}</p> : null}
              {importing ? (
                <p className="text-[12px] leading-relaxed text-muted">
                  长篇小说会分批写入；关闭对话框不会停止任务，重新打开会继续显示进度。
                </p>
              ) : null}
              {pollFailed ? (
                <p className="text-[12px] leading-relaxed text-muted">
                  暂时无法读取任务进度，后台任务不受影响；可以重试读取或关闭后稍后再看。
                </p>
              ) : null}
              {error ? <p className="text-[12px] leading-relaxed text-error">{error}</p> : null}
              {pollFailed && jobId ? (
                <button
                  type="button"
                  onClick={() => {
                    setError(null)
                    setPhase('importing')
                  }}
                  className="rounded-md bg-ink px-3 py-1.5 text-[12px] text-bg hover:opacity-90"
                >
                  重试读取
                </button>
              ) : null}
              {importFailed ? (
                <div className="flex flex-wrap items-center gap-2">
                  {jobId ? (
                    <button
                      type="button"
                      onClick={() => void handleResume()}
                      className="rounded-md bg-ink px-3 py-1.5 text-[12px] text-bg hover:opacity-90"
                    >
                      继续导入
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={handleRetryImport}
                    className="rounded-md border border-border px-3 py-1.5 text-[12px] text-ink hover:bg-hover"
                  >
                    {file ? '重新导入' : '重新选择文件'}
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <div
                  onDragOver={(event) => {
                    event.preventDefault()
                    setDragging(true)
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={handleDrop}
                  className={`flex flex-col items-center justify-center gap-2 rounded-md border border-dashed px-4 py-6 text-center ${
                    dragging ? 'border-ink bg-hover' : 'border-border bg-bg'
                  }`}
                >
                  <FileText className="h-5 w-5 text-muted" />
                  <p className="text-[12px] text-muted">把 TXT 拖到这里，或</p>
                  <button
                    type="button"
                    onClick={() => inputRef.current?.click()}
                    disabled={busy}
                    className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[12px] text-ink hover:bg-hover disabled:opacity-40"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    选择文件
                  </button>
                  <input
                    ref={inputRef}
                    type="file"
                    accept=".txt,text/plain"
                    className="hidden"
                    onChange={handleInputChange}
                  />
                  {file ? (
                    <p className="max-w-full truncate text-[12px] text-muted" title={file.name}>
                      {file.name}
                    </p>
                  ) : null}
                </div>
              </div>

              {phase === 'previewing' ? <p className="text-[12px] text-muted">正在识别文件…</p> : null}

              {file && phase !== 'previewing' ? (
                <div
                  className={`rounded-md border px-3 py-2 ${
                    preview?.encoding_fallback ? 'border-warning/60 bg-bg' : 'border-border bg-bg'
                  }`}
                >
                  <p
                    className={`text-[12px] leading-relaxed ${
                      preview?.encoding_fallback ? 'text-warning' : 'text-muted'
                    }`}
                  >
                    {preview?.encoding_fallback
                      ? '编码是自动识别后回退的结果，可能出现乱码。可以手动指定编码重新识别：'
                      : '如果正文出现乱码，可以手动指定编码重新识别：'}
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <select
                      value={encoding}
                      onChange={(event) => setEncoding(event.target.value)}
                      disabled={busy}
                      aria-label="文件编码"
                      className="rounded-md border border-border bg-panel px-2 py-1 text-[12px] text-ink"
                    >
                      {ENCODING_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => file && void runPreview(file, encoding || undefined)}
                      className="rounded-md border border-border px-2 py-1 text-[12px] text-ink hover:bg-hover disabled:opacity-40"
                    >
                      重新识别
                    </button>
                  </div>
                </div>
              ) : null}

              {preview ? (
                <>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted">
                    <span>
                      识别编码：<span className="text-ink">{preview.encoding || '未知'}</span>
                      {preview.encoding_fallback ? '（回退）' : ''}
                    </span>
                    <span>
                      总字数：<span className="font-mono text-ink">{preview.total_chars}</span>
                    </span>
                    <span>
                      章节：<span className="font-mono text-ink">{preview.chapters.length}</span>
                    </span>
                  </div>

                  <label className="block">
                    <span className="text-[12px] text-muted">书名</span>
                    <input
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      disabled={busy}
                      placeholder={preview.suggested_title}
                      className="mt-1 w-full rounded-md border border-border bg-bg px-2 py-1.5 text-[13px] text-ink outline-none focus:border-ink"
                    />
                  </label>

                  <fieldset className="flex items-center gap-4">
                    <legend className="text-[12px] text-muted">拆章方式</legend>
                    {(['auto', 'single'] as const).map((value) => (
                      <label key={value} className="flex items-center gap-1.5 text-[12px] text-ink">
                        <input
                          type="radio"
                          name="import-split"
                          checked={split === value}
                          onChange={() => setSplit(value)}
                          disabled={busy}
                        />
                        {value === 'auto' ? '按章节标题自动拆分' : '整篇作为一章'}
                      </label>
                    ))}
                  </fieldset>

                  <div>
                    <p className="text-[12px] text-muted">
                      章节预览
                      {preview.chapters.length > PREVIEW_LIMIT ? (
                        <span className="ml-1 text-muted">
                          （仅展示前 {PREVIEW_LIMIT} 章，共 {preview.chapters.length} 章）
                        </span>
                      ) : null}
                    </p>
                    <ul className="mt-1 max-h-[220px] space-y-1 overflow-y-auto rounded-md border border-border bg-bg p-2">
                      {previewChapters.map((chapter) => (
                        <li key={`${chapter.index}-${chapter.title}`} className="text-[12px] leading-relaxed">
                          <span className="text-ink">
                            {chapter.index}. {chapter.title || '未命名章节'}
                          </span>
                          <span className="ml-2 font-mono text-muted">{chapter.char_count} 字</span>
                          {chapter.preview ? <p className="truncate text-muted">{chapter.preview}</p> : null}
                        </li>
                      ))}
                    </ul>
                  </div>

                  {preview.warnings.length > 0 ? (
                    <ul className="space-y-1 rounded-md border border-border bg-bg px-3 py-2">
                      {preview.warnings.map((warning) => (
                        <li key={warning} className="text-[12px] leading-relaxed text-warning">
                          {warning}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </>
              ) : null}

              {error ? (
                <p className="text-[12px] leading-relaxed text-error">{error}</p>
              ) : null}
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-3">
          {phase === 'done' ? (
            <button
              type="button"
              onClick={close}
              className="rounded-md border border-border px-3 py-1.5 text-[12px] text-ink hover:bg-hover"
            >
              完成
            </button>
          ) : importing || pollFailed ? (
            <button
              type="button"
              onClick={close}
              className="rounded-md border border-border px-3 py-1.5 text-[12px] text-muted hover:bg-hover hover:text-ink"
            >
              关闭（后台继续）
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={close}
                className="rounded-md border border-border px-3 py-1.5 text-[12px] text-muted hover:bg-hover hover:text-ink"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleImport()}
                disabled={!file || !preview || phase !== 'preview'}
                className="rounded-md bg-ink px-3 py-1.5 text-[12px] text-bg hover:opacity-90 disabled:opacity-40"
              >
                确认导入
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  )
}
