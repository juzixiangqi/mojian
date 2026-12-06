/** 人物卡列表、详情与人物图谱 */
import { create } from 'zustand'
import { api } from '../services/api'
import type { Character, CharacterFact, CharacterRelation, CharacterSummary } from '../types/api'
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
  loadList: (bookId: string) => Promise<void>
  openDetail: (characterId: string) => Promise<void>
  closeDetail: () => void
  loadFactsAsOf: (characterId: string, asOfChapter: number) => Promise<void>
  clearFactsAsOf: () => void
  setView: (view: CharacterView) => void
  loadRelations: (bookId: string) => Promise<void>
}

export const useCharacterStore = create<CharacterState>((set) => ({
  list: [],
  detail: null,
  loading: false,
  error: null,
  factsAsOf: null,
  view: 'list',
  relations: [],
  relationsLoading: false,
  relationsError: null,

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
    set({ loading: true, error: null, detail: null, factsAsOf: null })
    try {
      const detail = await api.getCharacter(characterId)
      set({ detail, loading: false })
    } catch (error) {
      set({ loading: false, error: toMessage(error) })
    }
  },

  closeDetail: () => set({ detail: null, factsAsOf: null }),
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
}))
