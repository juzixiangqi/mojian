/** 伏笔 Tab：四列看板（未回收 / 推进中 / 已回收 / 已遗忘）+ 详情编辑 */
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Plus } from 'lucide-react'
import { useBookStore } from '../../store/useBookStore'
import { useForeshadowStore } from '../../store/useForeshadowStore'
import { jumpToText } from '../../store/useJumpStore'
import type { Foreshadowing, ForeshadowStatus } from '../../types/api'
import { chapterTitle, useChapterMap } from '../../utils/chapters'
import { quoteExcerpt } from '../../utils/format'
import { EmptyState } from '../common/EmptyState'

const COLUMNS: { status: ForeshadowStatus; label: string }[] = [
  { status: 'open', label: '未回收' },
  { status: 'in_progress', label: '推进中' },
  { status: 'resolved', label: '已回收' },
  { status: 'forgotten', label: '已遗忘' },
]

const FIELD_CLASS =
  'mt-1 w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-info'
const LABEL_CLASS = 'block text-[12px] text-muted'
const PRIMARY_BUTTON =
  'rounded-md border border-ink px-3 py-1.5 text-[13px] text-ink hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50'
const GHOST_BUTTON =
  'flex items-center gap-1 rounded-md px-2 py-1 text-[13px] text-muted hover:bg-hover hover:text-ink'

/** 看板：拖拽跨列移动，乐观更新 */
function Board({ items }: { items: Foreshadowing[] }) {
  const chapters = useChapterMap()
  const update = useForeshadowStore((state) => state.update)
  const select = useForeshadowStore((state) => state.select)
  const justCreatedId = useForeshadowStore((state) => state.justCreatedId)

  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverStatus, setDragOverStatus] = useState<ForeshadowStatus | null>(null)

  const drop = (status: ForeshadowStatus) => {
    setDragOverStatus(null)
    const id = draggingId
    setDraggingId(null)
    if (!id) return
    const item = items.find((candidate) => candidate.id === id)
    if (!item || item.status === status) return
    void update(id, { status })
  }

  return (
    <div className="flex h-full gap-3 overflow-x-auto px-3 pt-2 pb-6">
      {COLUMNS.map((column) => {
        const columnItems = items.filter((item) => item.status === column.status)
        const isOver = dragOverStatus === column.status
        return (
          <section
            key={column.status}
            onDragOver={(event) => {
              event.preventDefault()
              setDragOverStatus(column.status)
            }}
            onDragLeave={(event) => {
              // 移到子元素上也会触发 dragleave，这里忽略仍在列内的情况
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
              setDragOverStatus(null)
            }}
            onDrop={(event) => {
              event.preventDefault()
              drop(column.status)
            }}
            className={`flex w-[190px] shrink-0 flex-col rounded-md border ${
              isOver ? 'border-info' : 'border-border'
            }`}
          >
            <header className="flex shrink-0 items-center justify-between px-2.5 py-2">
              <h3 className="text-[12px] text-ink">{column.label}</h3>
              <span className="font-mono text-[11px] text-muted">{columnItems.length}</span>
            </header>

            <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-2">
              {columnItems.map((item) => (
                <li key={item.id} className="group relative">
                  <button
                    type="button"
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', item.id)
                      setDraggingId(item.id)
                    }}
                    onDragEnd={() => {
                      setDraggingId(null)
                      setDragOverStatus(null)
                    }}
                    onClick={() => select(item.id)}
                    className={`block w-full rounded-md border border-border bg-bg p-2.5 pr-8 text-left hover:bg-hover ${
                      item.id === justCreatedId ? 'ring-1 ring-foreshadow' : ''
                    }`}
                  >
                    <p className="text-[13px] leading-snug text-ink">{item.title}</p>
                    <p className="mt-1 text-[11px] text-muted">
                      埋设于{' '}
                      {item.planted_chapter_id ? chapterTitle(chapters, item.planted_chapter_id) : '未指定章节'}
                    </p>
                  </button>
                  {item.status === 'open' || item.status === 'in_progress' ? (
                    <button
                      type="button"
                      title="标记为已回收"
                      aria-label={`把「${item.title}」标记为已回收`}
                      onClick={() => void update(item.id, { status: 'resolved' })}
                      className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded text-muted opacity-0 hover:bg-hover hover:text-success focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </li>
              ))}
              {columnItems.length === 0 ? (
                <li className="px-1 py-4 text-center text-[12px] text-muted">暂无</li>
              ) : null}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

/** 详情：查看与编辑；状态选择框同时是跨列移动的键盘入口 */
function Detail({ item }: { item: Foreshadowing }) {
  const chapters = useChapterMap()
  const chapterList = useBookStore((state) => state.chapters)
  const update = useForeshadowStore((state) => state.update)
  const select = useForeshadowStore((state) => state.select)

  const [title, setTitle] = useState(item.title)
  const [status, setStatus] = useState<ForeshadowStatus>(item.status)
  const [plantedChapterId, setPlantedChapterId] = useState(item.planted_chapter_id)
  const [plantedExcerpt, setPlantedExcerpt] = useState(item.planted_excerpt)
  const [plannedPayoff, setPlannedPayoff] = useState(item.planned_payoff)
  const [savedHint, setSavedHint] = useState(false)
  const hintTimerRef = useRef<number | null>(null)

  useEffect(() => {
    setTitle(item.title)
    setStatus(item.status)
    setPlantedChapterId(item.planted_chapter_id)
    setPlantedExcerpt(item.planted_excerpt)
    setPlannedPayoff(item.planned_payoff)
  }, [item])

  useEffect(
    () => () => {
      if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current)
    },
    [],
  )

  const save = () => {
    void update(item.id, {
      title: title.trim() || item.title,
      planted_chapter_id: plantedChapterId,
      planted_excerpt: plantedExcerpt,
      planned_payoff: plannedPayoff,
    })
    setSavedHint(true)
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current)
    hintTimerRef.current = window.setTimeout(() => {
      hintTimerRef.current = null
      setSavedHint(false)
    }, 1500)
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <button type="button" onClick={() => select(null)} className={GHOST_BUTTON}>
          <ArrowLeft className="h-4 w-4" />
          看板
        </button>
        <span className="ml-auto text-[12px] text-muted">{savedHint ? '已保存' : ''}</span>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <label className={LABEL_CLASS}>
          标题
          <input value={title} onChange={(event) => setTitle(event.target.value)} className={FIELD_CLASS} />
        </label>

        <label className={LABEL_CLASS}>
          状态
          <select
            value={status}
            onChange={(event) => {
              const next = event.target.value as ForeshadowStatus
              setStatus(next)
              void update(item.id, { status: next })
            }}
            className={FIELD_CLASS}
          >
            {COLUMNS.map((column) => (
              <option key={column.status} value={column.status}>
                {column.label}
              </option>
            ))}
          </select>
        </label>

        <label className={LABEL_CLASS}>
          埋设章节
          <select
            value={plantedChapterId}
            onChange={(event) => setPlantedChapterId(event.target.value)}
            className={FIELD_CLASS}
          >
            {plantedChapterId ? null : <option value="">未指定章节</option>}
            {chapterList.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>
                {chapter.title}
              </option>
            ))}
          </select>
        </label>

        <div>
          <label className={LABEL_CLASS}>
            埋设原文
            <textarea
              value={plantedExcerpt}
              rows={3}
              onChange={(event) => setPlantedExcerpt(event.target.value)}
              className={`${FIELD_CLASS} font-serif leading-relaxed`}
            />
          </label>
          {item.planted_excerpt && item.planted_chapter_id ? (
            <button
              type="button"
              onClick={() => jumpToText(item.planted_chapter_id, 0, 0, item.planted_excerpt)}
              className="mt-1 text-[12px] text-muted hover:text-ink hover:underline"
            >
              在正文中查看
            </button>
          ) : null}
        </div>

        <label className={LABEL_CLASS}>
          计划回收点
          <textarea
            value={plannedPayoff}
            rows={3}
            onChange={(event) => setPlannedPayoff(event.target.value)}
            className={FIELD_CLASS}
          />
        </label>

        <section>
          <h3 className="text-[12px] text-muted">关联线索</h3>
          {item.related_clues.length === 0 ? (
            <p className="mt-2 text-[13px] text-muted">后端还没有返回关联线索。</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {item.related_clues.map((clue, index) => (
                <li key={`${clue.chapter_id}-${index}`}>
                  <button
                    type="button"
                    onClick={() =>
                      jumpToText(clue.chapter_id, clue.start_offset ?? 0, clue.end_offset ?? 0, clue.excerpt)
                    }
                    className="block w-full rounded-md border border-border bg-bg p-2.5 text-left hover:bg-hover"
                  >
                    <span className="text-[11px] text-muted">{chapterTitle(chapters, clue.chapter_id)}</span>
                    <p className="mt-1 font-serif text-[13px] leading-relaxed text-ink">
                      {quoteExcerpt(clue.excerpt)}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <button type="button" onClick={save} className={PRIMARY_BUTTON}>
          保存
        </button>
      </div>
    </div>
  )
}

/** 手动新建伏笔 */
function CreateForm({ onDone }: { onDone: () => void }) {
  const bookId = useBookStore((state) => state.book?.id ?? null)
  const chapterId = useBookStore((state) => state.chapter?.id ?? null)
  const chapterList = useBookStore((state) => state.chapters)
  const create = useForeshadowStore((state) => state.create)

  const [title, setTitle] = useState('')
  const [plantedChapterId, setPlantedChapterId] = useState(chapterId ?? '')
  const [plantedExcerpt, setPlantedExcerpt] = useState('')
  const [plannedPayoff, setPlannedPayoff] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const submit = async () => {
    if (!bookId || !title.trim() || !plantedChapterId) return
    setSubmitting(true)
    try {
      await create(bookId, {
        title: title.trim(),
        status: 'open',
        planted_chapter_id: plantedChapterId,
        planted_excerpt: plantedExcerpt,
        planned_payoff: plannedPayoff,
      })
      onDone()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <button type="button" onClick={onDone} className={GHOST_BUTTON}>
          <ArrowLeft className="h-4 w-4" />
          看板
        </button>
        <span className="ml-auto text-[12px] text-muted">新建伏笔</span>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <label className={LABEL_CLASS}>
          标题
          <input
            value={title}
            placeholder="例如：铜钥匙的深齿痕"
            onChange={(event) => setTitle(event.target.value)}
            className={FIELD_CLASS}
          />
        </label>

        <label className={LABEL_CLASS}>
          埋设章节
          <select
            value={plantedChapterId}
            onChange={(event) => setPlantedChapterId(event.target.value)}
            className={FIELD_CLASS}
          >
            {chapterList.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>
                {chapter.title}
              </option>
            ))}
          </select>
        </label>

        <label className={LABEL_CLASS}>
          埋设原文
          <textarea
            value={plantedExcerpt}
            rows={3}
            onChange={(event) => setPlantedExcerpt(event.target.value)}
            className={`${FIELD_CLASS} font-serif leading-relaxed`}
          />
        </label>

        <label className={LABEL_CLASS}>
          计划回收点
          <textarea
            value={plannedPayoff}
            rows={3}
            onChange={(event) => setPlannedPayoff(event.target.value)}
            className={FIELD_CLASS}
          />
        </label>

        <button
          type="button"
          onClick={() => void submit()}
          disabled={submitting || !title.trim() || !plantedChapterId}
          className={PRIMARY_BUTTON}
        >
          创建
        </button>
      </div>
    </div>
  )
}

export function ForeshadowTab() {
  const bookId = useBookStore((state) => state.book?.id ?? null)
  const items = useForeshadowStore((state) => state.items)
  const loading = useForeshadowStore((state) => state.loading)
  const error = useForeshadowStore((state) => state.error)
  const selectedId = useForeshadowStore((state) => state.selectedId)
  const justCreatedId = useForeshadowStore((state) => state.justCreatedId)
  const load = useForeshadowStore((state) => state.load)
  const clearJustCreated = useForeshadowStore((state) => state.clearJustCreated)

  const [creating, setCreating] = useState(false)
  const requestedRef = useRef<string | null>(null)

  useEffect(() => {
    if (!bookId || requestedRef.current === bookId) return
    requestedRef.current = bookId
    void load(bookId)
  }, [bookId, load])

  /** 刚登记的伏笔高亮 2 秒后淡出标记 */
  useEffect(() => {
    if (!justCreatedId) return
    const timer = window.setTimeout(clearJustCreated, 2000)
    return () => window.clearTimeout(timer)
  }, [justCreatedId, clearJustCreated])

  const selected = items.find((item) => item.id === selectedId) ?? null
  if (selected) return <Detail item={selected} />
  if (creating) return <CreateForm onDone={() => setCreating(false)} />

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center justify-between px-4 pt-3 pb-1">
        <h2 className="text-[12px] text-muted">{items.length > 0 ? `共 ${items.length} 条伏笔` : '伏笔'}</h2>
        <button type="button" onClick={() => setCreating(true)} className={GHOST_BUTTON}>
          <Plus className="h-3.5 w-3.5" />
          新建伏笔
        </button>
      </header>

      {error ? <p className="px-4 pt-2 text-[12px] text-error">{error}</p> : null}

      <div className="min-h-0 flex-1">
        {loading && items.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-muted">加载中…</p>
        ) : items.length === 0 ? (
          <EmptyState title="埋下第一个伏笔后，我会帮你盯着它" hint="也可以在审阅里把疑似伏笔登记进来。" />
        ) : (
          <Board items={items} />
        )}
      </div>
    </div>
  )
}
