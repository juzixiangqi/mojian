/** 人物卡列表、详情、人物图谱，以及作者对记忆（人物 / 事实）的修正 */
import { create } from 'zustand'
import { api } from '../services/api'
import type {
  Character,
  CharacterFact,
  CharacterFactInput,
  CharacterFactPatch,
  CharacterPatch,
  CharacterRelation,
  CharacterSummary,
} from '../types/api'
import { toMessage } from '../utils/format'

export type CharacterView = 'list' | 'graph'

interface CharacterState {
  list: CharacterSummary[]
  detail: Character | null
  loading: boolean
  error: string | null
  /** 「截至第 N 章」的事实快照 */
  factsAsOf: { chapter: number; facts: CharacterFact[] } | null
  /** 列表 / 图谱视图 */
  view: CharacterView
  relations: CharacterRelation[]
  relationsLoading: boolean
  relationsError: string | null
  /** 记忆修正请求进行中 */
  saving: boolean
  /** 记忆修正失败的原因，直接展示给作者 */
  mutationError: string | null
  loadList: (bookId: string) => Promise<void>
  openDetail: (characterId: string) => Promise<void>
  closeDetail: () => void
  loadFactsAsOf: (characterId: string, asOfChapter: number) => Promise<void>
  clearFactsAsOf: () => void
  setView: (view: CharacterView) => void
  loadRelations: (bookId: string) => Promise<void>
  /** 修正人物基本信息（别名、描述） */
  saveCharacter: (characterId: string, patch: CharacterPatch) => Promise<void>
  /** 修正一条事实 */
  saveFact: (factId: string, patch: CharacterFactPatch) => Promise<void>
  /** 手工补一条事实 */
  addFact: (characterId: string, input: CharacterFactInput) => Promise<void>
  /** 删除一条事实 */
  removeFact: (factId: string) => Promise<void>
  clearMutationError: () => void
}

export const useCharacterStore = create<CharacterState>((set, get) => {
  /** 修正成功后拉一次详情，让本地立刻反映服务器上的新值 */
  const refreshDetail = async (characterId: string): Promise<void> => {
    const detail = await api.getCharacter(characterId)
    set({ detail })

    // 正在看「截至第 N 章」时，快照也要跟着变
    const asOf = get().factsAsOf
    if (asOf) {
      try {
        const facts = await api.getCharacterFacts(characterId, asOf.chapter)
        set({ factsAsOf: { chapter: asOf.chapter, facts } })
      } catch {
        // 快照刷新失败不影响本次修正的结果
      }
    }

    // 列表里的姓名、别名、描述同样来自详情接口，顺带刷新
    try {
      const list = await api.listCharacters(detail.book_id)
      set({ list })
    } catch {
      // 列表刷新失败不影响本次修正的结果
    }
  }

  /** 统一包一层：进行中 -> 调接口 -> 刷新详情；失败把原因留下来给面板展示 */
  const mutate = async (task: () => Promise<void>): Promise<void> => {
    set({ saving: true, mutationError: null })
    try {
      await task()
    } catch (error) {
      set({ mutationError: toMessage(error) })
    } finally {
      set({ saving: false })
    }
  }

  return {
    list: [],
    detail: null,
    loading: false,
    error: null,
    factsAsOf: null,
    view: 'list',
    relations: [],
    relationsLoading: false,
    relationsError: null,
    saving: false,
    mutationError: null,

    loadList: async (bookId) => {
      set({ loading: true, error: null })
      try {
        const list = await api.listCharacters(bookId)
        set({ list, loading: false })
      } catch (error) {
        set({ loading: false, error: toMessage(error) })
      }
    },

    openDetail: async (characterId) => {
      set({ loading: true, error: null, detail: null, factsAsOf: null, mutationError: null })
      try {
        const detail = await api.getCharacter(characterId)
        set({ detail, loading: false })
      } catch (error) {
        set({ loading: false, error: toMessage(error) })
      }
    },

    closeDetail: () => set({ detail: null, factsAsOf: null, mutationError: null }),
    clearFactsAsOf: () => set({ factsAsOf: null }),

    loadFactsAsOf: async (characterId, asOfChapter) => {
      try {
        const facts = await api.getCharacterFacts(characterId, asOfChapter)
        set({ factsAsOf: { chapter: asOfChapter, facts } })
      } catch (error) {
        set({ error: toMessage(error) })
      }
    },

    setView: (view) => set({ view }),

    loadRelations: async (bookId) => {
      set({ relationsLoading: true, relationsError: null })
      try {
        const relations = await api.listRelations(bookId)
        set({ relations, relationsLoading: false })
      } catch (error) {
        set({ relationsLoading: false, relationsError: toMessage(error) })
      }
    },

    saveCharacter: async (characterId, patch) => {
      await mutate(async () => {
        await api.updateCharacter(characterId, patch)
        await refreshDetail(characterId)
      })
    },

    saveFact: async (factId, patch) => {
      const characterId = get().detail?.id
      if (!characterId) return
      await mutate(async () => {
        await api.updateCharacterFact(factId, patch)
        await refreshDetail(characterId)
      })
    },

    addFact: async (characterId, input) => {
      await mutate(async () => {
        await api.addCharacterFact(characterId, input)
        await refreshDetail(characterId)
      })
    },

    removeFact: async (factId) => {
      const characterId = get().detail?.id
      if (!characterId) return
      await mutate(async () => {
        await api.deleteCharacterFact(factId)
        await refreshDetail(characterId)
      })
    },

    clearMutationError: () => set({ mutationError: null }),
  }
})
