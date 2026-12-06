/** 问答对话：回答只引用正文，不生成新情节 */
import { create } from 'zustand'
import { api } from '../services/api'
import type { Citation } from '../types/api'
import { toMessage } from '../utils/format'

export interface QaMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  citations?: Citation[]
  failed?: boolean
}

interface QaState {
  messages: QaMessage[]
  asking: boolean
  ask: (bookId: string, question: string) => Promise<void>
  clear: () => void
}

let messageCounter = 0
function nextId(): string {
  messageCounter += 1
  return `qa-${Date.now().toString(36)}-${messageCounter}`
}

export const useQaStore = create<QaState>((set) => ({
  messages: [],
  asking: false,

  ask: async (bookId, question) => {
    const trimmed = question.trim()
    if (!trimmed) return
    set((state) => ({ messages: [...state.messages, { id: nextId(), role: 'user', content: trimmed }], asking: true }))
    try {
      const result = await api.query(bookId, trimmed)
      set((state) => ({
        messages: [
          ...state.messages,
          { id: nextId(), role: 'assistant', content: result.answer, citations: result.citations },
        ],
      }))
    } catch (error) {
      set((state) => ({
        messages: [
          ...state.messages,
          { id: nextId(), role: 'assistant', content: `检索失败：${toMessage(error)}`, failed: true },
        ],
      }))
    } finally {
      set({ asking: false })
    }
  },

  clear: () => set({ messages: [] }),
}))
