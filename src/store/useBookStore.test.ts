import { describe, expect, it, vi } from 'vitest'
import type { Chapter, SaveContentResult } from '../types/api'

const BASE_CHAPTERS: Record<string, Chapter> = {
  'ch-1': {
    id: 'ch-1',
    book_id: 'book-1',
    title: '第一章',
    sort_order: 1,
    word_count: 10,
    updated_at: 'v1',
    content: '第一章正文内容',
  },
  'ch-2': {
    id: 'ch-2',
    book_id: 'book-1',
    title: '第二章',
    sort_order: 2,
    word_count: 20,
    updated_at: 'v2',
    content: '第二章正文内容',
  },
}

interface SaveCall {
  chapterId: string
  content: string
  baseUpdatedAt?: string | null
  resolve: (result: SaveContentResult) => void
  reject: (error: unknown) => void
}

function result(updatedAt: string, reindex: 'ok' | 'failed' | 'skipped' = 'ok'): SaveContentResult {
  return { word_count: 3, saved_at: `saved-${updatedAt}`, updated_at: updatedAt, reindex_status: reindex }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * 用受控的假 API 替换 services/api：
 * 保存请求先挂起，由用例决定何时成功 / 409，从而稳定复现串行与竞态。
 */
async function setup() {
  vi.resetModules()
  const saveCalls: SaveCall[] = []
  const serverVersions: Record<string, string> = {}

  const getChapter = vi.fn(async (chapterId: string) => {
    const chapter = BASE_CHAPTERS[chapterId]
    if (!chapter) throw new Error(`章节不存在：${chapterId}`)
    return { ...chapter, updated_at: serverVersions[chapterId] ?? chapter.updated_at }
  })
  const listIssues = vi.fn(async () => [])
  const analyzeChapter = vi.fn(async () => {
    throw new Error('单测不触发分析')
  })
  const saveChapterContent = vi.fn(
    (chapterId: string, content: string, baseUpdatedAt?: string | null) =>
      new Promise<SaveContentResult>((resolve, reject) => {
        saveCalls.push({ chapterId, content, baseUpdatedAt, resolve, reject })
      }),
  )

  vi.doMock('../services/api', () => ({
    api: { saveChapterContent, getChapter, listIssues, analyzeChapter },
    IS_MOCK: true,
  }))

  const { useBookStore } = await import('./useBookStore')
  // resetModules 之后必须用同一份模块实例里的错误类，否则 instanceof 不成立
  const { ChapterConflictError } = await import('../services/errors')
  return { store: useBookStore, saveCalls, getChapter, serverVersions, ChapterConflictError }
}

describe('保存串行化', () => {
  it('同一章同时只有一个 PUT 在飞，排队内容只保留最新一份', async () => {
    const { store, saveCalls } = await setup()

    void store.getState().saveContent('ch-1', '甲')
    void store.getState().saveContent('ch-1', '甲乙')
    void store.getState().saveContent('ch-1', '甲乙丙')

    expect(saveCalls).toHaveLength(1)
    expect(saveCalls[0]).toMatchObject({ chapterId: 'ch-1', content: '甲', baseUpdatedAt: null })

    saveCalls[0].resolve(result('v2'))
    await vi.waitFor(() => expect(saveCalls).toHaveLength(2))
    expect(saveCalls[1].content).toBe('甲乙丙')
    // 第二次请求带上第一次成功返回的版本，而不是再次强制覆盖
    expect(saveCalls[1].baseUpdatedAt).toBe('v2')

    saveCalls[1].resolve(result('v3'))
    await vi.waitFor(() => expect(store.getState().saveStates['ch-1']?.status).toBe('saved'))
    expect(store.getState().versions['ch-1']).toBe('v3')
  })

  it('不同章节互不阻塞', async () => {
    const { store, saveCalls } = await setup()

    void store.getState().saveContent('ch-1', '甲')
    void store.getState().saveContent('ch-2', '乙')

    expect(saveCalls.map((call) => call.chapterId)).toEqual(['ch-1', 'ch-2'])
  })
})

describe('版本冲突', () => {
  it('409 时按章记录冲突状态，丢弃排队内容并暂停该章保存', async () => {
    const { store, saveCalls, ChapterConflictError } = await setup()

    void store.getState().saveContent('ch-1', '甲')
    void store.getState().saveContent('ch-1', '乙')
    saveCalls[0].reject(new ChapterConflictError('章节已被其他保存更新', 'v9'))

    await vi.waitFor(() => expect(store.getState().saveStates['ch-1']?.status).toBe('conflict'))
    expect(store.getState().conflicts['ch-1']).toEqual({ chapterId: 'ch-1', currentUpdatedAt: 'v9' })
    expect(store.getState().saveStates['ch-1']?.error).toBeNull()

    // 排队中的内容不再发出；冲突未处理前新的保存请求也被忽略
    await flush()
    expect(saveCalls).toHaveLength(1)
    void store.getState().saveContent('ch-1', '丙')
    await flush()
    expect(saveCalls).toHaveLength(1)
  })

  it('冲突按章保存：切走再切回仍能看到该章冲突', async () => {
    const { store, saveCalls, ChapterConflictError } = await setup()
    await store.getState().selectChapter('ch-1')

    void store.getState().saveContent('ch-1', '甲')
    saveCalls[0].reject(new ChapterConflictError('冲突', 'v9'))
    await vi.waitFor(() => expect(store.getState().conflicts['ch-1']).toBeDefined())

    await store.getState().selectChapter('ch-2')
    expect(store.getState().conflicts['ch-1']).toBeDefined()
    expect(store.getState().saveStates['ch-2']).toBeUndefined()

    await store.getState().selectChapter('ch-1')
    expect(store.getState().conflicts['ch-1']?.currentUpdatedAt).toBe('v9')
    expect(store.getState().saveStates['ch-1']?.status).toBe('conflict')
  })
})

describe('过期响应丢弃', () => {
  it('重新加载后，在飞的旧成功响应不改版本、不清服务器内容', async () => {
    const { store, saveCalls } = await setup()
    await store.getState().selectChapter('ch-1')
    expect(store.getState().versions['ch-1']).toBe('v1')

    void store.getState().saveContent('ch-1', '本地改动')
    await store.getState().reloadChapter('ch-1')

    saveCalls[0].resolve(result('v2'))
    await flush()

    const state = store.getState()
    expect(state.versions['ch-1']).toBe('v1')
    expect(state.chapter?.content).toBe('第一章正文内容')
    expect(state.saveStates['ch-1']?.status).toBe('idle')
    expect(state.drafts['ch-1']).toBeUndefined()
  })

  it('重新加载后，旧请求迟到的 409 不再写入冲突', async () => {
    const { store, saveCalls, ChapterConflictError } = await setup()
    await store.getState().selectChapter('ch-1')

    void store.getState().saveContent('ch-1', '本地改动')
    await store.getState().reloadChapter('ch-1')

    saveCalls[0].reject(new ChapterConflictError('迟到的冲突', 'v9'))
    await flush()

    expect(store.getState().conflicts).toEqual({})
    expect(store.getState().saveStates['ch-1']?.status).toBe('idle')
  })
})

describe('索引状态', () => {
  it('reindex_status=failed 只标记检索索引待重建，仍算保存成功', async () => {
    const { store, saveCalls } = await setup()

    void store.getState().saveContent('ch-1', '甲')
    saveCalls[0].resolve(result('v2', 'failed'))

    await vi.waitFor(() => expect(store.getState().saveStates['ch-1']?.status).toBe('saved'))
    const state = store.getState()
    expect(state.saveStates['ch-1']?.reindexFailed).toBe(true)
    expect(state.saveStates['ch-1']?.error).toBeNull()
    expect(state.conflicts).toEqual({})
    expect(state.versions['ch-1']).toBe('v2')
  })

  it('reindex_status=ok 时不带索引提示', async () => {
    const { store, saveCalls } = await setup()

    void store.getState().saveContent('ch-1', '甲')
    saveCalls[0].resolve(result('v2', 'ok'))

    await vi.waitFor(() => expect(store.getState().saveStates['ch-1']?.status).toBe('saved'))
    expect(store.getState().saveStates['ch-1']?.reindexFailed).toBe(false)
  })

  it('保存成功只清掉与已保存内容一致的草稿，不覆盖更新的输入', async () => {
    const { store, saveCalls } = await setup()

    void store.getState().saveContent('ch-1', '甲')
    store.getState().setDraft('ch-1', '甲乙')
    saveCalls[0].resolve(result('v2'))
    await vi.waitFor(() => expect(store.getState().saveStates['ch-1']?.status).toBe('saved'))
    expect(store.getState().drafts['ch-1']).toBe('甲乙')

    void store.getState().saveContent('ch-1', '甲乙')
    await vi.waitFor(() => expect(saveCalls).toHaveLength(2))
    saveCalls[1].resolve(result('v3'))
    await vi.waitFor(() => expect(store.getState().versions['ch-1']).toBe('v3'))
    expect(store.getState().drafts['ch-1']).toBeUndefined()
  })
})

describe('章节切换的草稿与版本恢复', () => {
  it('有草稿时切走再切回恢复草稿字数，并保留已知 base 版本', async () => {
    const { store } = await setup()
    await store.getState().selectChapter('ch-1')
    expect(store.getState().versions['ch-1']).toBe('v1')

    store.getState().setDraft('ch-1', '本地草稿')
    await store.getState().selectChapter('ch-2')
    expect(store.getState().chapter?.id).toBe('ch-2')

    await store.getState().selectChapter('ch-1')
    const state = store.getState()
    expect(state.chapter?.id).toBe('ch-1')
    expect(state.drafts['ch-1']).toBe('本地草稿')
    expect(state.wordCount).toBe(4)
    expect(state.versions['ch-1']).toBe('v1')
  })

  it('没有草稿时切回该章采用服务器版本与字数', async () => {
    const { store, serverVersions } = await setup()
    await store.getState().selectChapter('ch-1')
    serverVersions['ch-1'] = 'v9'

    await store.getState().selectChapter('ch-2')
    await store.getState().selectChapter('ch-1')

    expect(store.getState().versions['ch-1']).toBe('v9')
    expect(store.getState().wordCount).toBe(10)
    expect(store.getState().drafts['ch-1']).toBeUndefined()
  })
})
