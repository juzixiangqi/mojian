/** 记忆 Tab：查看写作时真正会被注入模型的上下文，以及各层预算占用 */
import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { PanelProps } from '../../plugins/types'
import { api } from '../../services/api'
import type { MemoryContext } from '../../types/api'
import { formatClock, toMessage } from '../../utils/format'
import { EmptyState } from '../common/EmptyState'

const BADGE_CLASS = 'rounded border border-border px-1.5 py-0.5 text-[11px] text-muted'

export function MemoryTab({ bookId, chapterId, chapter }: PanelProps) {
  const [context, setContext] = useState<MemoryContext | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')

  const load = useCallback(
    async (retrievalQuery?: string) => {
      if (!bookId || !chapterId) return
      setLoading(true)
      setError('')
      try {
        const next = await api.getMemoryContext(bookId, chapterId, retrievalQuery)
        setContext(next)
      } catch (reason) {
        setError(toMessage(reason))
      } finally {
        setLoading(false)
      }
    },
    [bookId, chapterId],
  )

  useEffect(() => {
    if (!bookId || !chapterId) {
      setContext(null)
      return
    }
    void load()
  }, [bookId, chapterId, chapter?.updated_at, load])

  if (!bookId || !chapterId || !chapter) {
    return <EmptyState title="打开一章再查看记忆。" hint="这里会显示当前章写作时会送进模型的上下文。" />
  }

  const budget = context?.budget
  const ratio = budget && budget.total_chars > 0 ? budget.used_chars / budget.total_chars : 0

  return (
    <div className="flex h-full flex-col">
      <header className="shrink-0 border-b border-border px-4 py-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-[12px] text-muted">写作记忆上下文</h2>
          {context ? <span className={BADGE_CLASS}>{formatClock(context.generated_at)}</span> : null}
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-muted">
          按预算分层注入：当前章 → 长期事实与设定 → 伏笔 → 跨章摘要 → 检索召回。
        </p>
        {budget ? (
          <div className="mt-2">
            <div className="flex items-center justify-between text-[12px] text-muted">
              <span>
                {budget.used_chars} / {budget.total_chars} 字
              </span>
              <span>约 {budget.approx_tokens} tokens</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-hover">
              <div
                className="h-full rounded-full bg-info transition-[width] duration-200"
                style={{ width: `${Math.min(100, ratio * 100)}%` }}
              />
            </div>
            <p className="mt-1 text-[11px] text-muted">剩余预算 {budget.remaining_chars} 字</p>
          </div>
        ) : null}
      </header>

      <div className="shrink-0 border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void load(query)
            }}
            placeholder="补充检索词（可选），例如人物或线索"
            className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-info"
          />
          <button
            type="button"
            onClick={() => void load(query)}
            disabled={loading}
            title="刷新记忆上下文"
            aria-label="刷新记忆上下文"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border text-muted hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-3">
        {error ? <p className="px-1 py-4 text-[12px] leading-relaxed text-error">{error}</p> : null}
        {!context && loading ? <p className="px-1 py-6 text-[13px] text-muted">正在组装记忆…</p> : null}
        {!context && !loading && !error ? (
          <p className="px-1 py-6 text-[13px] text-muted">尚无记忆上下文。</p>
        ) : null}

        {context?.layers.map((layer) => (
          <section key={layer.id} className="mb-3">
            <div className="flex items-center justify-between gap-2 px-1">
              <h3 className="text-[12px] text-muted">
                {layer.label}
                {layer.truncated ? <span className="ml-1 text-warning">已裁剪</span> : null}
              </h3>
              <span className="text-[11px] text-muted">{layer.chars} 字</span>
            </div>
            <div className="mt-1.5 rounded-md border border-border bg-bg px-3 py-2">
              {layer.skipped ? (
                <p className="text-[12px] text-muted">本次未注入（没有数据或预算不足）。</p>
              ) : (
                <pre className="whitespace-pre-wrap break-words font-sans text-[12px] leading-relaxed text-ink">
                  {layer.text}
                </pre>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
