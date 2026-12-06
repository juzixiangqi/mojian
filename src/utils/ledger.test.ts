import { describe, expect, it, vi } from 'vitest'
import type { ChapterDigest, ChapterSnapshot, ResourceBalance } from '../types/api'
import { loadLedgerView, type LedgerClient } from './ledger'

const liveResource: ResourceBalance = {
  holder_type: 'character',
  holder_id: '1',
  holder_name: '沈砚',
  item: '银元',
  unit: '枚',
  balance: -3,
  latest_chapter_id: '2',
  latest_chapter_title: '第二章',
  latest_chapter_sort_order: 2,
  latest_evidence: '',
  flows: [],
}

/** 快照里带着分析时点的空账本，用来证明界面不用它 */
const snapshotWithEmptyResources: ChapterSnapshot = {
  source: 'snapshot',
  book_id: '1',
  chapter_id: 'ch-1',
  chapter_sort_order: 1,
  generated_at: '2026-01-01T00:00:00Z',
  characters: [],
  relations: [],
  resources: [],
  foreshadowings: [],
  issues: { total: 0, by_type: {}, by_severity: {} },
}

function client(overrides: Partial<LedgerClient> = {}): LedgerClient {
  return {
    getChapterSnapshot: vi.fn(async (): Promise<ChapterSnapshot | null> => snapshotWithEmptyResources),
    getBookState: vi.fn(async (): Promise<ChapterSnapshot> => ({ ...snapshotWithEmptyResources, source: 'computed' })),
    listBookResources: vi.fn(async () => [liveResource]),
    getChapterSummary: vi.fn(async () => null),
    ...overrides,
  }
}

describe('账本视图装配', () => {
  it('资源始终取实时接口，即使快照里是空账本', async () => {
    const api = client()
    const view = await loadLedgerView(api, '1', 'ch-1', 1)

    expect(api.listBookResources).toHaveBeenCalledWith('1', 1)
    expect(view.snapshot?.source).toBe('snapshot')
    expect(view.snapshot?.generated_at).toBe('2026-01-01T00:00:00Z')
    expect(view.resources).toEqual([liveResource])
    expect(view.resourcesError).toBeNull()
    expect(view.snapshotError).toBeNull()
  })

  it('没有快照时退回 /state 即时计算', async () => {
    const getBookState = vi.fn(async (): Promise<ChapterSnapshot> => ({
      ...snapshotWithEmptyResources,
      source: 'computed',
    }))
    const api = client({ getChapterSnapshot: vi.fn(async (): Promise<ChapterSnapshot | null> => null), getBookState })

    const view = await loadLedgerView(api, '1', 'ch-2', 2)
    expect(getBookState).toHaveBeenCalledWith('1', 2)
    expect(view.snapshot?.source).toBe('computed')
    expect(view.resources).toHaveLength(1)
  })

  it('资源接口失败只影响资源区，快照统计照常返回', async () => {
    const api = client({
      listBookResources: vi.fn(async () => {
        throw new Error('资源服务不可用')
      }),
    })

    const view = await loadLedgerView(api, '1', 'ch-1', 1)
    expect(view.resources).toEqual([])
    expect(view.resourcesError).toBe('资源服务不可用')
    expect(view.snapshot?.issues.total).toBe(0)
    expect(view.snapshotError).toBeNull()
  })

  it('快照读取失败不影响实时资源，错误交给面板', async () => {
    const api = client({
      getChapterSnapshot: vi.fn(async (): Promise<ChapterSnapshot | null> => {
        throw new Error('快照读取失败')
      }),
      getBookState: vi.fn(async (): Promise<ChapterSnapshot> => {
        throw new Error('状态计算失败')
      }),
    })

    const view = await loadLedgerView(api, '1', 'ch-1', 1)
    expect(view.snapshot).toBeNull()
    expect(view.snapshotError).toBe('快照读取失败')
    expect(view.resources).toEqual([liveResource])
    expect(view.resourcesError).toBeNull()
  })

  it('快照缺失且 /state 也失败时展示兜底错误', async () => {
    const api = client({
      getChapterSnapshot: vi.fn(async (): Promise<ChapterSnapshot | null> => null),
      getBookState: vi.fn(async (): Promise<ChapterSnapshot> => {
        throw new Error('该章节不存在')
      }),
    })

    const view = await loadLedgerView(api, '1', 'ch-9', 9)
    expect(view.snapshot).toBeNull()
    expect(view.snapshotError).toBe('该章节不存在')
    expect(view.resources).toHaveLength(1)
  })

  it('摘要单独请求，不混进快照数据', async () => {
    const digest: ChapterDigest = {
      chapter_id: 'ch-1',
      book_id: '1',
      summary: '本章摘要',
      key_events: ['事件一'],
      characters: [{ name: '沈砚', change: '被询问' }],
      open_threads: ['线索一'],
      generated_at: '2026-01-01T00:00:00Z',
      stale: true,
    }
    const api = client({ getChapterSummary: vi.fn(async () => digest) })

    const view = await loadLedgerView(api, '1', 'ch-1', 1)
    expect(api.getChapterSummary).toHaveBeenCalledWith('ch-1')
    expect(view.summary?.summary).toBe('本章摘要')
    expect(view.summary?.stale).toBe(true)
    expect(view.snapshot).not.toBeNull()
  })

  it('摘要请求失败只影响摘要区块', async () => {
    const api = client({
      getChapterSummary: vi.fn(async (): Promise<ChapterDigest | null> => {
        throw new Error('摘要服务不可用')
      }),
    })

    const view = await loadLedgerView(api, '1', 'ch-1', 1)
    expect(view.summary).toBeNull()
    expect(view.summaryError).toBe('摘要服务不可用')
    expect(view.snapshot?.source).toBe('snapshot')
    expect(view.resources).toEqual([liveResource])
    expect(view.snapshotError).toBeNull()
    expect(view.resourcesError).toBeNull()
  })
})
