/** 时间线事件 */
import { create } from 'zustand'
import { api } from '../services/api'
import type { TimelineEvent } from '../types/api'
import { toMessage } from '../utils/format'

interface TimelineState {
  events: TimelineEvent[]
  loading: boolean
  error: string | null
  load: (bookId: string) => Promise<void>
}

export const useTimelineStore = create<TimelineState>((set) => ({
  events: [],
  loading: false,
  error: null,

  load: async (bookId) => {
    set({ loading: true, error: null })
    try {
      const events = await api.getTimeline(bookId)
      set({ events, loading: false })
    } catch (error) {
      set({ loading: false, error: toMessage(error) })
    }
  },
}))
