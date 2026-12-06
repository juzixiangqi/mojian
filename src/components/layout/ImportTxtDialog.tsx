/**
 * TXT 导入对话框：选文件 → 预览（编码/字数/可编辑书名/拆章）→ 导入 → 打开新书。
 * 关闭时清空所有中间状态；导入中禁用按钮与 Esc，避免留下半截状态。
 */
import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent } from 'react'
import { FileText, Upload, X } from 'lucide-react'
import { api } from '../../services/api'
import { useBookStore } from '../../store/useBookStore'
import type { ImportPreview, ImportResult } from '../../types/api'
import { toMessage } from '../../utils/format'

type Phase = 'idle' | 'previewing' | 'preview' | 'importing' | 'done'

const ENCODING_OPTIONS = [
  { value: '', label: '自动识别' },
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'gb18030', label: 'GB18030' },
]

const INDEX_STATUS_TEXT: Record<string, string> = {
  fts_only: '全文检索索引已建立，向量索引会在首次保存正文或重新分析时补齐。',
}

function indexStatusText(status: string): string {
  return INDEX_STATUS_TEXT[status] ?? `索引状态：${status || '未知'}`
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

  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  /** 避免父组件每次渲染都重建监听 */
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  /** Esc 监听只绑定一次，用 ref 读取最新阶段 */
  const phaseRef = useRef(phase)
  phaseRef.current = phase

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
  }

  const busy = phase === 'importing' || phase === 'previewing'

  const close = () => {
    if (phase === 'importing') return
    reset()
    onCloseRef.current()
  }

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || phaseRef.current === 'importing') return
      event.stopPropagation()
      reset()
      onCloseRef.current()
    }
    window.addEventListener('keydown', handleKeyDown)
    dialogRef.current?.focus()
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      // 关闭后焦点回到触发按钮
      previous?.focus()
    }
    // phase 变化不需要重绑监听，用 ref 读取最新值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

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
    try {
      const imported = await api.importBook(file, {
        title: title.trim() || undefined,
        split,
        encoding: encoding || undefined,
      })
      setResult(imported)
      setPhase('done')
      // 刷新书籍列表并打开新书的第一个章节
      await useBookStore.getState().refreshBooks(imported.book_id)
    } catch (requestError) {
      // 保留文件与预览，方便改完编码/书名重试
      setError(toMessage(requestError))
      setPhase('preview')
    }
  }

  if (!open) return null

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
            disabled={phase === 'importing'}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink disabled:opacity-40"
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
                    <p className="text-[12px] text-muted">章节预览</p>
                    <ul className="mt-1 max-h-[220px] space-y-1 overflow-y-auto rounded-md border border-border bg-bg p-2">
                      {preview.chapters.map((chapter) => (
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

              {error ? <p className="text-[12px] leading-relaxed text-error">{error}</p> : null}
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
          ) : (
            <>
              <button
                type="button"
                onClick={close}
                disabled={phase === 'importing'}
                className="rounded-md border border-border px-3 py-1.5 text-[12px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleImport()}
                disabled={!file || !preview || phase !== 'preview'}
                className="rounded-md bg-ink px-3 py-1.5 text-[12px] text-bg hover:opacity-90 disabled:opacity-40"
              >
                {phase === 'importing' ? '导入中…' : '确认导入'}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  )
}
