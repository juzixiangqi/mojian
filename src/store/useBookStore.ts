/** 书籍、章节与保存状态（保存按章串行、乐观锁、冲突按章保存） */
import { create } from 'zustand'
import { ChapterConflictError } from '../services/errors'
import { api } from '../services/api'
import type { Book, Chapter, ChapterSummary, SaveContentResult } from '../types/api'
import { countWords, toMessage } from '../utils/format'
import { useIssueStore } from './useIssueStore'

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'conflict'

/** 保存冲突：本地内容保留在草稿里，等作者选择重新加载或覆盖保存 */
export interface SaveConflict {
  chapterId: string
  currentUpdatedAt: string | null
}

/** 每章一份保存状态，切换章节时各看各的 */
export interface ChapterSaveState {
  status: SaveStatus
  savedAt: string | null
  error: string | null
  /** 后端返回 reindex_status=failed：已保存但检索索引没重建 */
  reindexFailed: boolean
}

const IDLE_SAVE_STATE: ChapterSaveState = { status: 'idle', savedAt: null, error: null, reindexFailed: false }

interface BookState {
  books: Book[]
  book: Book | null
  chapters: ChapterSummary[]
  /** 当前章节详情（含正文）；切换章节时整体替换，避免编辑区闪烁 */
  chapter: Chapter | null
  loading: boolean
  loadingChapter: boolean
  error: string | null
  /** 按章保存状态 */
  saveStates: Record<string, ChapterSaveState>
  /** 按章保存冲突（有值时该章自动保存暂停） */
  conflicts: Record<string, SaveConflict>
  /** 按章未保存到服务器的本地内容；切走再切回时恢复 */
  drafts: Record<string, string>
  /** 按章已知的服务器版本时间戳，作为乐观锁 base */
  versions: Record<string, string>
  /** 状态栏字数：编辑时实时更新，保存后与后端返回对齐 */
  wordCount: number
  init: () => Promise<void>
  /** 刷新书籍列表并打开指定书（TXT 导入完成后用），失败只写 error */
  refreshBooks: (preferredBookId?: string) => Promise<void>
  /** 只重拉当前书的章节摘要（批量分析后字数/更新时间可能变化） */
  refreshChapters: () => Promise<void>
  createBook: (title: string) => Promise<void>
  selectChapter: (chapterId: string) => Promise<void>
  createChapter: (title: string) => Promise<void>
  setWordCount: (count: number) => void
  /** 记录本地未保存内容，切章后可恢复 */
  setDraft: (chapterId: string, content: string) => void
  /** 保存正文；同一章串行，冲突时直接忽略 */
  saveContent: (chapterId: string, content: string) => Promise<void>
  /** 放弃本地内容，拉取服务器最新版本 */
  reloadChapter: (chapterId: string) => Promise<void>
  /** 不带 base_updated_at 强制覆盖服务器版本 */
  forceSave: (chapterId: string, content: string) => Promise<void>
}

/** 连续切换章节时，只有最后一次请求的结果会被采纳 */
let selectToken = 0
/** 同一章同时只跑一个 PUT；在飞时新内容进队列 */
const inflight = new Map<string, number>()
const queued = new Map<string, { content: string; seq: number }>()
/** 每章已采纳的请求序号，用于丢弃过期响应 */
const appliedSeq = new Map<string, number>()
let saveSeq = 0

export const useBookStore = create<BookState>((set, get) => {
  const setSaveState = (chapterId: string, patch: Partial<ChapterSaveState>) => {
    set((state) => ({
      saveStates: {
        ...state.saveStates,
        [chapterId]: { ...(state.saveStates[chapterId] ?? IDLE_SAVE_STATE), ...patch },
      },
    }))
  }

  const queueSave = (chapterId: string, content: string): number => {
    const seq = ++saveSeq
    if (inflight.has(chapterId)) {
      // 已有 PUT 在飞：只保留最新一份内容，等它回来后接着发
      queued.set(chapterId, { content, seq })
      return seq
    }
    void runSave(chapterId, content, seq, false)
    return seq
  }

  /** 带版本信息的保存：串行执行，冲突即停 */
  const runSave = async (chapterId: string, content: string, seq: number, forced: boolean): Promise<void> => {
    inflight.set(chapterId, seq)
    let current = { content, seq }
    let force = forced
    try {
      for (;;) {
        const baseUpdatedAt = force ? null : (get().versions[chapterId] ?? null)
        setSaveState(chapterId, { status: 'saving', error: null })

        try {
          const result = await api.saveChapterContent(chapterId, current.content, baseUpdatedAt)
          applySaved(chapterId, current.content, current.seq, result)
        } catch (error) {
          if (error instanceof ChapterConflictError) {
            // 只有最新一次尝试才写冲突，避免旧请求把新状态盖掉
            if (current.seq >= (appliedSeq.get(chapterId) ?? 0)) {
              set((state) => ({
                conflicts: {
                  ...state.conflicts,
                  [chapterId]: { chapterId, currentUpdatedAt: error.currentUpdatedAt },
                },
                saveStates: {
                  ...state.saveStates,
                  [chapterId]: { status: 'conflict', savedAt: null, error: null, reindexFailed: false },
                },
              }))
            }
            queued.delete(chapterId)
            return
          }
          setSaveState(chapterId, { status: 'error', error: toMessage(error) })
          return
        }

        const next = queued.get(chapterId)
        queued.delete(chapterId)
        // 没有排队内容，或排队内容是更早的请求，就结束
        if (!next || next.seq <= current.seq) return
        current = next
        force = false
      }
    } finally {
      inflight.delete(chapterId)
    }
  }

  const applySaved = (chapterId: string, content: string, seq: number, result: SaveContentResult) => {
    // 过期响应（已有更晚的请求被采纳）直接丢弃，不回退状态
    if (seq < (appliedSeq.get(chapterId) ?? 0)) return
    appliedSeq.set(chapterId, seq)

    const version = result.updated_at ?? result.saved_at
    set((state) => {
      const drafts = { ...state.drafts }
      // 只有草稿仍是刚保存的内容时才清掉，避免覆盖用户的新输入
      if (drafts[chapterId] === content) delete drafts[chapterId]

      return {
        versions: { ...state.versions, [chapterId]: version },
        drafts,
        chapters: state.chapters.map((item) =>
          item.id === chapterId ? { ...item, word_count: result.word_count, updated_at: version } : item,
        ),
        chapter:
          state.chapter && state.chapter.id === chapterId
            ? { ...state.chapter, content, word_count: result.word_count, updated_at: version }
            : state.chapter,
        saveStates: {
          ...state.saveStates,
          [chapterId]: {
            status: 'saved',
            savedAt: result.saved_at,
            error: null,
            reindexFailed: result.reindex_status === 'failed',
          },
        },
      }
    })

    // 保存成功后自动触发分析（同一章节 60 秒内不重复触发；空章节不分析）
    if (content.trim()) void useIssueStore.getState().runAnalysis(chapterId)
  }

  const clearConflict = (chapterId: string) => {
    set((state) => {
      const conflicts = { ...state.conflicts }
      delete conflicts[chapterId]
      return { conflicts }
    })
  }

  return {
    books: [],
    book: null,
    chapters: [],
    chapter: null,
    loading: true,
    loadingChapter: false,
    error: null,
    saveStates: {},
    conflicts: {},
    drafts: {},
    versions: {},
    wordCount: 0,

    init: async () => {
      set({ loading: true, error: null })
      try {
        const books = await api.listBooks()
        const book = books[0] ?? null
        if (!book) {
          set({ books, book: null, chapters: [], chapter: null, loading: false })
          return
        }
        const chapters = [...(await api.listChapters(book.id))].sort((a, b) => a.sort_order - b.sort_order)
        set({ books, book, chapters, loading: false })
        if (chapters[0]) await get().selectChapter(chapters[0].id)
      } catch (error) {
        set({ loading: false, error: toMessage(error) })
      }
    },

    refreshBooks: async (preferredBookId) => {
      try {
        const books = await api.listBooks()
        const book =
          (preferredBookId ? books.find((item) => item.id === preferredBookId) : undefined) ??
          books.find((item) => item.id === get().book?.id) ??
          books[0] ??
          null
        if (!book) {
          set({ books, book: null, chapters: [], chapter: null, wordCount: 0 })
          return
        }
        const chapters = [...(await api.listChapters(book.id))].sort((a, b) => a.sort_order - b.sort_order)
        // 先清掉当前章，避免 selectChapter 判定为同一章而跳过加载
        set({ books, book, chapters, chapter: null, wordCount: 0 })
        if (chapters[0]) await get().selectChapter(chapters[0].id)
      } catch (error) {
        set({ error: toMessage(error) })
      }
    },

    refreshChapters: async () => {
      const { book } = get()
      if (!book) return
      try {
        const chapters = [...(await api.listChapters(book.id))].sort((a, b) => a.sort_order - b.sort_order)
        set({ chapters })
      } catch (error) {
        set({ error: toMessage(error) })
      }
    },

    createBook: async (title) => {
      set({ loading: true, error: null })
      try {
        const book = await api.createBook({ title })
        set((state) => ({ books: [...state.books, book], book, chapters: [], chapter: null, loading: false }))
      } catch (error) {
        set({ loading: false, error: toMessage(error) })
      }
    },

    selectChapter: async (chapterId) => {
      if (get().chapter?.id === chapterId) return
      const token = ++selectToken
      set({ loadingChapter: true })
      try {
        const chapter = await api.getChapter(chapterId)
        if (token !== selectToken) return
        // 冲突与草稿按章保留：切回来还能看到该章未保存的内容
        set((state) => ({
          chapter,
          loadingChapter: false,
          wordCount: state.drafts[chapterId] ? countWords(state.drafts[chapterId]) : chapter.word_count,
          versions: {
            ...state.versions,
            // 该章有未保存草稿时，不用服务器版本覆盖已知 base
            [chapterId]: state.drafts[chapterId] ? (state.versions[chapterId] ?? chapter.updated_at) : chapter.updated_at,
          },
        }))
        await useIssueStore.getState().loadIssues(chapterId)
      } catch (error) {
        if (token !== selectToken) return
        set({ loadingChapter: false, error: toMessage(error) })
      }
    },

    createChapter: async (title) => {
      const { book } = get()
      if (!book) return
      try {
        const sortOrder = get().chapters.reduce((max, item) => Math.max(max, item.sort_order), 0) + 1
        const created = await api.createChapter(book.id, { title, sort_order: sortOrder })
        set((state) => ({ chapters: [...state.chapters, created] }))
        await get().selectChapter(created.id)
      } catch (error) {
        set({ error: toMessage(error) })
      }
    },

    setWordCount: (wordCount) => set({ wordCount }),

    setDraft: (chapterId, content) => set((state) => ({ drafts: { ...state.drafts, [chapterId]: content } })),

    saveContent: async (chapterId, content) => {
      // 冲突未处理时不再自动保存，等作者选择重新加载或覆盖
      if (get().conflicts[chapterId]) return
      queueSave(chapterId, content)
    },

    reloadChapter: async (chapterId) => {
      // 放弃本地内容：清掉排队中的保存，并让在飞的旧响应作废
      queued.delete(chapterId)
      appliedSeq.set(chapterId, ++saveSeq)
      try {
        const chapter = await api.getChapter(chapterId)
        set((state) => {
          const drafts = { ...state.drafts }
          delete drafts[chapterId]
          const conflicts = { ...state.conflicts }
          delete conflicts[chapterId]
          return {
            chapter: state.chapter && state.chapter.id === chapterId ? chapter : state.chapter,
            chapters: state.chapters.map((item) =>
              item.id === chapterId
                ? { ...item, word_count: chapter.word_count, updated_at: chapter.updated_at }
                : item,
            ),
            versions: { ...state.versions, [chapterId]: chapter.updated_at },
            drafts,
            conflicts,
            saveStates: { ...state.saveStates, [chapterId]: { ...IDLE_SAVE_STATE } },
            wordCount: state.chapter?.id === chapterId ? chapter.word_count : state.wordCount,
          }
        })
        await useIssueStore.getState().loadIssues(chapterId)
      } catch (error) {
        setSaveState(chapterId, { status: 'error', error: toMessage(error) })
      }
    },

    forceSave: async (chapterId, content) => {
      clearConflict(chapterId)
      // 强制覆盖要打断排队与串行状态：新请求序号最大，旧响应会因序号落后被丢弃
      const seq = ++saveSeq
      queued.set(chapterId, { content, seq })
      if (!inflight.has(chapterId)) {
        queued.delete(chapterId)
        void runSave(chapterId, content, seq, true)
      }
    },
  }
})
