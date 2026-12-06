/** 书籍、章节与保存状态 */
import { create } from 'zustand'
import { api } from '../services/api'
import type { Book, Chapter, ChapterSummary } from '../types/api'
import { toMessage } from '../utils/format'
import { useIssueStore } from './useIssueStore'

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

interface BookState {
  books: Book[]
  book: Book | null
  chapters: ChapterSummary[]
  /** 当前章节详情（含正文）；切换章节时整体替换，避免编辑区闪烁 */
  chapter: Chapter | null
  loading: boolean
  loadingChapter: boolean
  error: string | null
  saveStatus: SaveStatus
  savedAt: string | null
  saveError: string | null
  /** 状态栏字数：编辑时实时更新，保存后与后端返回对齐 */
  wordCount: number
  init: () => Promise<void>
  createBook: (title: string) => Promise<void>
  selectChapter: (chapterId: string) => Promise<void>
  createChapter: (title: string) => Promise<void>
  setWordCount: (count: number) => void
  saveContent: (chapterId: string, content: string) => Promise<void>
}

/** 连续切换章节时，只有最后一次请求的结果会被采纳 */
let selectToken = 0

export const useBookStore = create<BookState>((set, get) => ({
  books: [],
  book: null,
  chapters: [],
  chapter: null,
  loading: true,
  loadingChapter: false,
  error: null,
  saveStatus: 'idle',
  savedAt: null,
  saveError: null,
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
      set({
        chapter,
        loadingChapter: false,
        saveStatus: 'idle',
        savedAt: null,
        saveError: null,
        wordCount: chapter.word_count,
      })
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

  saveContent: async (chapterId, content) => {
    set({ saveStatus: 'saving', saveError: null })
    try {
      const result = await api.saveChapterContent(chapterId, content)
      set((state) => ({
        saveStatus: 'saved',
        savedAt: result.saved_at,
        chapters: state.chapters.map((item) =>
          item.id === chapterId ? { ...item, word_count: result.word_count, updated_at: result.saved_at } : item,
        ),
        chapter:
          state.chapter && state.chapter.id === chapterId
            ? { ...state.chapter, content, word_count: result.word_count, updated_at: result.saved_at }
            : state.chapter,
      }))
      // 保存成功后自动触发分析（同一章节 60 秒内不重复触发；空章节不分析）
      if (content.trim()) void useIssueStore.getState().runAnalysis(chapterId)
    } catch (error) {
      set({ saveStatus: 'error', saveError: toMessage(error) })
    }
  },
}))
