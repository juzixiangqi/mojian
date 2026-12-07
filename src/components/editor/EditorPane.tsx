/**
 * 中间栏：写作区。
 * 负责正文编辑、停止输入 2 秒后自动保存、标注渲染、悬浮卡片与正文定位。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import type { Editor } from '@tiptap/core'
import {
  clearEditorFlash,
  flashEditorRange,
  IssueHighlight,
  resolveTextRange,
  setEditorIssues,
} from '../../editor/extensions/IssueHighlight'
import { Placeholder } from '../../editor/extensions/Placeholder'
import { buildTextSegments, docToPlainText, plainTextToDoc, plainToPm } from '../../editor/offsets'
import { useAppStore } from '../../store/useAppStore'
import { useBookStore } from '../../store/useBookStore'
import { useIssueStore } from '../../store/useIssueStore'
import { useJumpStore } from '../../store/useJumpStore'
import type { Issue } from '../../types/api'
import { countWords, formatClock } from '../../utils/format'
import { ForeshadowQuickCapture } from './ForeshadowQuickCapture'
import { IssueCard } from './IssueCard'

/** 停止输入 2 秒后自动保存 */
const AUTOSAVE_DELAY_MS = 2000
/** 跳转定位高亮的持续时间 */
const FLASH_DURATION_MS = 1400

/**
 * 章节正文以纯文本保存，因此编辑器只保留段落结构与硬换行，
 * 不提供富文本格式，避免保存时丢失格式或让偏移量失真。
 */
const extensions = [
  StarterKit.configure({
    blockquote: false,
    bold: false,
    bulletList: false,
    code: false,
    codeBlock: false,
    dropcursor: false,
    gapcursor: false,
    heading: false,
    horizontalRule: false,
    italic: false,
    link: false,
    listItem: false,
    listKeymap: false,
    orderedList: false,
    strike: false,
    trailingNode: false,
    underline: false,
  }),
  Placeholder.configure({ placeholder: '在这里写下这一章……' }),
  IssueHighlight,
]

export function EditorPane() {
  const bookId = useBookStore((state) => state.book?.id ?? null)
  const chapterId = useBookStore((state) => state.chapter?.id ?? null)
  const chapterTitle = useBookStore((state) => state.chapter?.title ?? '')
  const issues = useIssueStore((state) => (chapterId ? state.issuesByChapter[chapterId] : undefined))
  const request = useJumpStore((state) => state.request)
  const conflict = useBookStore((state) => (chapterId ? state.conflicts[chapterId] : undefined))
  /** 只处理当前章节的冲突，切到别的章节时不受影响 */
  const activeConflict = conflict ?? null

  const scrollRef = useRef<HTMLDivElement>(null)
  /** 编辑器当前装载的章节 id，用于把输入内容绑定到正确的章节 */
  const loadedChapterIdRef = useRef<string | null>(null)
  const pendingRef = useRef<{ chapterId: string; content: string } | null>(null)
  const autosaveTimerRef = useRef<number | null>(null)
  const flashTimerRef = useRef<number | null>(null)
  const [hovered, setHovered] = useState<{ issue: Issue; rect: DOMRect } | null>(null)

  /** 文档变化：更新字数，重置 2 秒自动保存计时 */
  const handleDocChange = useCallback((instance: Editor) => {
    const chapterId = loadedChapterIdRef.current
    if (!chapterId) return
    const content = docToPlainText(instance.state.doc)
    useBookStore.getState().setWordCount(countWords(content))
    // 本地内容按章留一份草稿：切走再切回、或冲突时都不会丢
    useBookStore.getState().setDraft(chapterId, content)
    pendingRef.current = { chapterId, content }

    // 冲突未处理时暂停自动保存，避免反复写服务器
    const { conflicts } = useBookStore.getState()
    if (conflicts[chapterId]) return

    if (autosaveTimerRef.current !== null) window.clearTimeout(autosaveTimerRef.current)
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null
      const pending = pendingRef.current
      pendingRef.current = null
      if (pending) void useBookStore.getState().saveContent(pending.chapterId, pending.content)
    }, AUTOSAVE_DELAY_MS)
  }, [])

  /** 立即落盘未保存的内容（切换章节、卸载编辑器时调用） */
  const flushPending = useCallback(() => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
    const pending = pendingRef.current
    pendingRef.current = null
    if (pending) void useBookStore.getState().saveContent(pending.chapterId, pending.content)
  }, [])

  const editor = useEditor({
    extensions,
    content: plainTextToDoc(useBookStore.getState().chapter?.content ?? ''),
    editable: true,
    editorProps: {
      attributes: { class: 'mojian-prose', spellcheck: 'false', 'aria-label': '章节正文' },
    },
    onUpdate: ({ editor: instance }) => handleDocChange(instance),
  })

  /** 切换章节：先保存上一章，再整体替换正文 */
  useEffect(() => {
    if (!editor || !chapterId || loadedChapterIdRef.current === chapterId) return
    flushPending()
    const state = useBookStore.getState()
    // 有该章未保存的草稿（含冲突场景）就恢复草稿，否则用服务器正文
    const content = state.drafts[chapterId] ?? state.chapter?.content ?? ''
    editor.commands.setContent(plainTextToDoc(content), { emitUpdate: false })
    loadedChapterIdRef.current = chapterId
    setHovered(null)
    scrollRef.current?.scrollTo({ top: 0 })
  }, [editor, chapterId, flushPending])

  /** 卸载时落盘未保存内容 */
  useEffect(() => flushPending, [flushPending])

  /** issues 变化时重建正文标注（只发 meta 事务，不会触发保存） */
  useEffect(() => {
    if (!editor) return
    setEditorIssues(editor, issues ?? [])
  }, [editor, issues])

  /** 响应跳转请求：滚动到目标位置并短暂高亮，不改变选区 */
  useEffect(() => {
    if (!editor || !request || !chapterId) return
    if (request.chapterId !== chapterId || loadedChapterIdRef.current !== chapterId) return

    const frame = window.requestAnimationFrame(() => {
      const doc = editor.state.doc
      const range = resolveTextRange(docToPlainText(doc), {
        start: request.startOffset,
        end: request.endOffset,
        excerpt: request.excerpt,
      })
      const from = range?.from ?? request.startOffset
      const to = range?.to ?? request.endOffset

      const container = scrollRef.current
      const pos = plainToPm(buildTextSegments(doc), from)
      if (container && pos !== null) {
        const coords = editor.view.coordsAtPos(pos)
        const rect = container.getBoundingClientRect()
        container.scrollTop = Math.max(0, container.scrollTop + (coords.top - rect.top) - rect.height / 3)
      }

      if (to > from) {
        flashEditorRange(editor, from, to)
        if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
        flashTimerRef.current = window.setTimeout(() => {
          flashTimerRef.current = null
          clearEditorFlash(editor)
        }, FLASH_DURATION_MS)
      }

      useJumpStore.getState().clear()
    })

    return () => window.cancelAnimationFrame(frame)
  }, [editor, request, chapterId])

  /** Ctrl+S 立即保存 */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      const currentChapterId = loadedChapterIdRef.current
      if (!editor || !currentChapterId) return
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current)
        autosaveTimerRef.current = null
      }
      pendingRef.current = null
      void useBookStore.getState().saveContent(currentChapterId, docToPlainText(editor.state.doc))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editor])

  /** 鼠标移到标注上：浮出卡片 */
  const handleMouseOver = (event: MouseEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-issue-id]')
    const issue = target ? issues?.find((item) => item.id === target.dataset.issueId) : undefined
    setHovered(issue && target ? { issue, rect: target.getBoundingClientRect() } : null)
  }

  /** 点击标注：右栏展开并定位到审阅条目 */
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const issueId = (event.target as HTMLElement).closest<HTMLElement>('[data-issue-id]')?.dataset.issueId
    if (!issueId) return
    useAppStore.getState().setRightCollapsed(false)
    useAppStore.getState().setActiveTab('review')
    useIssueStore.getState().focusIssue(issueId)
  }

  /** 冲突处理①：放弃本地内容，载入服务器最新版本 */
  const handleReloadConflict = async () => {
    if (!chapterId || !editor) return
    await useBookStore.getState().reloadChapter(chapterId)
    const latest = useBookStore.getState().chapter
    pendingRef.current = null
    editor.commands.setContent(plainTextToDoc(latest?.content ?? ''), { emitUpdate: false })
    loadedChapterIdRef.current = chapterId
    setHovered(null)
    scrollRef.current?.scrollTo({ top: 0 })
  }

  /** 冲突处理②：保留本地内容，强制覆盖服务器版本 */
  const handleForceSaveConflict = async () => {
    if (!chapterId || !editor) return
    const content = docToPlainText(editor.state.doc)
    pendingRef.current = null
    await useBookStore.getState().forceSave(chapterId, content)
  }

  return (
    <div className="relative h-full bg-bg">
      <div
        ref={scrollRef}
        className="h-full overflow-y-auto px-8"
        onMouseOver={handleMouseOver}
        onMouseLeave={() => setHovered(null)}
        onClick={handleClick}
      >
        {/* 冲突提示放在正文上方，不用弹窗，不抢焦点 */}
      {activeConflict ? (
        <div
          role="status"
          className="sticky top-0 z-10 border-b border-border bg-panel/95 backdrop-blur-sm"
        >
          <div className="mx-auto flex w-full max-w-[720px] items-center gap-3 py-2 text-[12px]">
            <span className="text-warning">
              服务器上有更新版本，本地内容尚未保存
              {activeConflict.currentUpdatedAt ? `（${formatClock(activeConflict.currentUpdatedAt)}）` : ''}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => void handleReloadConflict()}
                className="rounded border border-border px-2 py-0.5 text-muted hover:bg-hover hover:text-ink"
              >
                重新加载
              </button>
              <button
                type="button"
                onClick={() => void handleForceSaveConflict()}
                className="rounded border border-border px-2 py-0.5 text-ink hover:bg-hover"
              >
                覆盖保存
              </button>
            </span>
          </div>
        </div>
      ) : null}

        <div className="mx-auto w-full max-w-[720px] pt-14 pb-40">
          <h1 className="mb-10 font-serif text-[24px] leading-snug text-ink">{chapterTitle}</h1>
          <EditorContent editor={editor} />
        </div>
        {hovered ? <IssueCard issue={hovered.issue} rect={hovered.rect} /> : null}
      </div>

      <ForeshadowQuickCapture editor={editor} bookId={bookId} chapterId={chapterId} />
    </div>
  )
}
