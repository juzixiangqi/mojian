/** 世界观设定：列表与增删改，成功后立刻替换本地数据 */
import { create } from 'zustand'
import { api } from '../services/api'
import type { Setting, SettingDraft, SettingInput, SettingPatch } from '../types/api'
import { toMessage } from '../utils/format'

interface SettingState {
  items: Setting[]
  loading: boolean
  error: string | null
  /** 新建 / 编辑 / 删除失败的原因，直接展示给作者 */
  mutationError: string | null
  /** AI 整理进行中与失败原因 */
  organizing: boolean
  organizeError: string | null
  load: (bookId: string) => Promise<void>
  /** 只生成草稿，不写库；失败时返回 null */
  organize: (bookId: string, text: string) => Promise<SettingDraft[] | null>
  /** 返回是否成功，成功时面板可以收起表单 */
  create: (bookId: string, input: SettingInput) => Promise<boolean>
  update: (settingId: string, patch: SettingPatch) => Promise<boolean>
  remove: (settingId: string) => Promise<boolean>
  clearMutationError: () => void
}

export const useSettingStore = create<SettingState>((set) => ({
  items: [],
  loading: false,
  error: null,
  mutationError: null,
  organizing: false,
  organizeError: null,

  load: async (bookId) => {
    set({ loading: true, error: null })
    try {
      const items = await api.listSettings(bookId)
      set({ items, loading: false })
    } catch (error) {
      set({ loading: false, error: toMessage(error) })
    }
  },

  create: async (bookId, input) => {
    set({ mutationError: null })
    try {
      const created = await api.createSetting(bookId, input)
      set((state) => ({ items: [...state.items, created] }))
      return true
    } catch (error) {
      set({ mutationError: toMessage(error) })
      return false
    }
  },

  update: async (settingId, patch) => {
    set({ mutationError: null })
    try {
      const updated = await api.updateSetting(settingId, patch)
      set((state) => ({ items: state.items.map((item) => (item.id === settingId ? updated : item)) }))
      return true
    } catch (error) {
      set({ mutationError: toMessage(error) })
      return false
    }
  },

  remove: async (settingId) => {
    set({ mutationError: null })
    try {
      await api.deleteSetting(settingId)
      set((state) => ({ items: state.items.filter((item) => item.id !== settingId) }))
      return true
    } catch (error) {
      set({ mutationError: toMessage(error) })
      return false
    }
  },

  organize: async (bookId, text) => {
    set({ organizing: true, organizeError: null })
    try {
      const drafts = await api.organizeSettings(bookId, text)
      set({ organizing: false })
      return drafts
    } catch (error) {
      set({ organizing: false, organizeError: toMessage(error) })
      return null
    }
  },

  clearMutationError: () => set({ mutationError: null }),
}))
