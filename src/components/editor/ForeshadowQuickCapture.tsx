/** 正文里的伏笔快捷入口：选中文字一键记下，并可就地回收未伏笔 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { Bookmark, ListChecks, Loader2 } from 'lucide-react'
import { useAppStore } from '../../store/useAppStore'
import { useForeshadowStore } from '../../store/useForeshadowStore'
import type { Foreshadowing } from '../../types/api'
import { chapterTitle, useChapterMap } from '../../utils/chapters'
import { toMessage } from '../../utils/format'
import { buildForeshadowTitle } from '../../utils/issueMeta'

const MAX_EXCERPT_CHARS = 500
const PANEL_ITEM_LIMIT = 6

interface ToastState {
  message: string
  action?: { label: string; run: () => void }
}

interface ForeshadowQuickCaptureProps {
  editor: Editor | null
  bookId: string | null
  chapterId: string | null
}

export function ForeshadowQuickCapture({ editor, bookId, chapterId }: ForeshadowQuickCaptureProps) {
  const items = useForeshadowStore((state) => state.items)
  const loading = useForeshadowStore((state) => state.loading)
  const error = useForeshadowStore((state) => state.error)
  const load = useForeshadowStore((state) => state.load)
  const create = useForeshadowStore((state) => state.create)
  const update = useForeshadowStore((state) => state.update)
  const chapters = useChapterMap()

  const [selectionText, setSelectionText] = useState('')
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [capturing, setCapturing] = useState(false)
  const [toast, setToast] = useState<ToastState | null>(null)

  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const requestedRef = useRef<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  const showToast = useCallback((message: string, action?: ToastState['action']) => {
    setToast({ message, action })
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null
      setToast(null)
    }, 3600)
  }, [])

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    },
    [],
  )

  /** 伏笔面板可能从未打开过，正文里的快捷入口自己拉一次列表 */
  useEffect(() => {
    if (!bookId || requestedRef.current === bookId) return
    requestedRef.current = bookId
    void load(bookId)
  }, [bookId, load])

  /** 切章后旧选区不能带到新章节里 */
  useEffect(() => {
    setSelectionText('')
    setOpen(false)
    setTitle('')
  }, [chapterId])

  useEffect(() => {
    if (!editor) {
      setSelectionText('')
      return
    }
    const syncSelection = () => {
      const { from, to } = editor.state.selection
      setSelectionText(from === to ? '' : editor.state.doc.textBetween(from, to, '\n').trim())
    }
    editor.on('selectionUpdate', syncSelection)
    editor.on('update', syncSelection)
    syncSelection()
    return () => {
      editor.off('selectionUpdate', syncSelection)
      editor.off('update', syncSelection)
    }
  }, [editor])

  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onMouseDown = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => document.removeEventListener('mousedown', onMouseDown)
  }, [open])

  const openItems = useMemo(
    () => items.filter((item) => item.status === 'open' || item.status === 'in_progress'),
    [items],
  )

  /** 当前章埋下的伏笔排在最前，紧接着是最近更新的 */
  const sortedOpenItems = useMemo(() => {
    const rank = (item: Foreshadowing) => (item.planted_chapter_id === chapterId ? 0 : 1)
    return [...openItems].sort(
      (left, right) => rank(left) - rank(right) || right.updated_at.localeCompare(left.updated_at),
    )
  }, [openItems, chapterId])

  const capture = useCallback(
    async (titleOverride?: string) => {
      if (!bookId || !chapterId || !editor) return
      let excerpt = selectionText
      if (!excerpt) {
        excerpt = editor.state.selection.$from.parent.textContent.trim()
      }
      excerpt = excerpt.slice(0, MAX_EXCERPT_CHARS)

      const finalTitle = (titleOverride ?? title).trim() || buildForeshadowTitle(excerpt)
      if (!finalTitle) return

      setCapturing(true)
      try {
        const created = await create(bookId, {
          title: finalTitle,
          status: 'open',
          planted_chapter_id: chapterId,
          planted_excerpt: excerpt,
          planned_payoff: '',
        })
        useForeshadowStore.getState().select(null)
        setTitle('')
        setOpen(false)
        showToast(`已记下伏笔「${created.title}」`, {
          label: '查看',
          run: () => {
            useAppStore.getState().setRightCollapsed(false)
            useAppStore.getState().setActiveTab('foreshadow')
          },
        })
      } catch (captureError) {
        showToast(`记下伏笔失败：${toMessage(captureError)}`)
      } finally {
        setCapturing(false)
      }
    },
    [bookId, chapterId, editor, selectionText, title, create, showToast],
  )

  const resolve = async (item: Foreshadowing) => {
    const previousStatus = item.status
    await update(item.id, { status: 'resolved' })
    showToast(`已回收「${item.title}」`, {
      label: '撤销',
      run: () => void update(item.id, { status: previousStatus }),
    })
  }

  /** 有选中文字时点一下就记下；没有选中则展开输入框 */
  const handlePrimary = () => {
    if (!bookId || !chapterId) return
    if (selectionText) {
      void capture(buildForeshadowTitle(selectionText))
      return
    }
    setOpen(true)
  }

  const openManagePanel = () => {
    setOpen(false)
    useAppStore.getState().setRightCollapsed(false)
    useAppStore.getState().setActiveTab('foreshadow')
  }

  /** Alt+Shift+F：有选中直接记下，没有选中则打开输入框 */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return
      if (!(event.altKey && event.shiftKey && event.key.toLowerCase() === 'f')) return
      if (!bookId || !chapterId) return
      event.preventDefault()
      if (selectionText) {
        void capture(buildForeshadowTitle(selectionText))
      } else {
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [bookId, chapterId, selectionText, capture])

  const selectedPreview = selectionText ? buildForeshadowTitle(selectionText) : ''

  return (
    <>
      <div ref={rootRef} className="absolute right-5 top-4 z-20">
        <div className="flex items-center rounded-full border border-border bg-panel/95 shadow-panel backdrop-blur-sm">
          <button
            type="button"
            onClick={handlePrimary}
            disabled={!bookId || !chapterId || capturing}
            title="记下当前选中的文字为伏笔（Alt+Shift+F）"
            className={`flex max-w-[360px] items-center gap-1.5 rounded-l-full py-1.5 pl-3 pr-2 text-[12px] disabled:opacity-50 ${
              selectionText ? 'text-foreshadow' : 'text-muted hover:text-ink'
            }`}
          >
            {capturing ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            ) : (
              <Bookmark className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="truncate">
              {selectedPreview ? `记为伏笔 · ${selectedPreview}` : '埋伏笔'}
            </span>
          </button>
          <div className="h-4 w-px bg-border" />
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            title="伏笔清单与快速回收"
            aria-expanded={open}
            className="flex items-center gap-1 rounded-r-full py-1.5 pl-2 pr-3 text-[12px] text-muted hover:text-ink"
          >
            <ListChecks className="h-3.5 w-3.5" />
            <span className="font-mono text-[11px]">{openItems.length}</span>
          </button>
        </div>

        {open ? (
          <div className="absolute right-0 top-[calc(100%+8px)] w-[340px] rounded-md border border-border bg-panel p-3 shadow-panel">
            <p className="text-[12px] text-muted">快速记录</p>
            <div className="mt-2 flex items-center gap-2">
              <input
                ref={inputRef}
                value={title}
                placeholder={
                  selectionText ? '当前选中文字会一起记下，可改标题' : '一句话记下伏笔，回车保存'
                }
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void capture()
                  }
                  if (event.key === 'Escape') setOpen(false)
                }}
                className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-info"
              />
              <button
                type="button"
                onClick={() => void capture()}
                disabled={capturing || (!title.trim() && !selectionText && !editor?.state.selection.$from.parent.textContent.trim())}
                className="shrink-0 rounded-md border border-ink px-2.5 py-1.5 text-[12px] text-ink hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                记下
              </button>
            </div>
            {selectionText ? (
              <p className="mt-1.5 truncate text-[11px] text-muted">
                将记录选中的 {selectionText.length} 字：{selectedPreview}
              </p>
            ) : null}

            <div className="mt-4 flex items-center justify-between">
              <p className="text-[12px] text-muted">未回收 {sortedOpenItems.length}</p>
              <button
                type="button"
                onClick={openManagePanel}
                className="text-[11px] text-muted hover:text-ink hover:underline"
              >
                在面板中管理
              </button>
            </div>

            <ul className="mt-2 max-h-[280px] space-y-1 overflow-y-auto">
              {loading && items.length === 0 ? (
                <li className="px-1 py-3 text-center text-[12px] text-muted">加载中…</li>
              ) : null}
              {sortedOpenItems.slice(0, PANEL_ITEM_LIMIT).map((item) => (
                <li
                  key={item.id}
                  className="flex items-center gap-2 rounded-md border border-border bg-bg px-2 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12px] text-ink">{item.title}</p>
                    <p className="truncate text-[11px] text-muted">
                      埋设于{' '}
                      {item.planted_chapter_id ? chapterTitle(chapters, item.planted_chapter_id) : '未指定章节'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void resolve(item)}
                    className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted hover:border-success hover:text-success"
                  >
                    回收
                  </button>
                </li>
              ))}
              {!loading && sortedOpenItems.length === 0 ? (
                <li className="px-1 py-3 text-center text-[12px] text-muted">没有未回收的伏笔</li>
              ) : null}
            </ul>

            {error ? <p className="mt-2 text-[11px] text-error">{error}</p> : null}
          </div>
        ) : null}
      </div>

      {toast ? (
        <div
          role="status"
          className="absolute bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-md border border-border bg-panel px-4 py-2 text-[13px] text-ink shadow-panel"
        >
          <span>{toast.message}</span>
          {toast.action ? (
            <button
              type="button"
              onClick={() => {
                toast.action?.run()
                setToast(null)
              }}
              className="text-muted underline decoration-border underline-offset-2 hover:text-ink hover:decoration-ink"
            >
              {toast.action.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
