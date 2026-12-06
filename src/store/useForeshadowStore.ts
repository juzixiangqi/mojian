/** 伏笔看板状态：跨列移动采用乐观更新 */
import { create } from 'zustand'
import { api } from '../services/api'
import type { Foreshadowing, ForeshadowingInput, ForeshadowingPatch } from '../types/api'
import { toMessage } from '../utils/format'

interface ForeshadowState {
  items: Foreshadowing[]
  loading: boolean
  error: string | null
  selectedId: string | null
  /** 刚登记的伏笔，用于在看板中高亮 */
  justCreatedId: string | null
  load: (bookId: string) => Promise<void>
  create: (bookId: string, input: ForeshadowingInput) => Promise<Foreshadowing>
  update: (foreshadowingId: string, patch: ForeshadowingPatch) => Promise<void>
  select: (foreshadowingId: string | null) => void
  clearJustCreated: () => void
}

export const useForeshadowStore = create<ForeshadowState>((set, get) => ({
  items: [],
  loading: false,
  error: null,
  selectedId: null,
  justCreatedId: null,

  load: async (bookId) => {
    set({ loading: true, error: null })
    try {
      const items = await api.listForeshadowings(bookId)
      set({ items, loading: false })
    } catch (error) {
      set({ loading: false, error: toMessage(error) })
    }
  },

  create: async (bookId, input) => {
    const created = await api.createForeshadowing(bookId, input)
    set((state) => ({ items: [...state.items, created], justCreatedId: created.id }))
    return created
  },

  update: async (foreshadowingId, patch) => {
    const snapshot = get().items
    set({
      items: snapshot.map((item) =>
        item.id === foreshadowingId ? { ...item, ...patch, updated_at: new Date().toISOString() } : item,
      ),
    })
    try {
      const updated = await api.updateForeshadowing(foreshadowingId, patch)
      set((state) => ({ items: state.items.map((item) => (item.id === foreshadowingId ? updated : item)) }))
    } catch (error) {
      set({ items: snapshot, error: toMessage(error) })
    }
  },

  select: (selectedId) => set({ selectedId }),
  clearJustCreated: () => set({ justCreatedId: null }),
}))
