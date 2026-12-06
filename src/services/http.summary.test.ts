import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpApi } from './http'

function stubFetch(payload: unknown, init: { ok?: boolean; status?: number; statusText?: string } = {}) {
  const response = {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: init.statusText ?? 'OK',
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
  const fetchMock = vi.fn(async () => response as unknown as Response)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('章节摘要 API', () => {
  it('200 时映射 id 与字段', async () => {
    const fetchMock = stubFetch({
      chapter_id: 1,
      book_id: 1,
      summary: '本章摘要',
      key_events: ['事件'],
      characters: [{ name: '沈砚', change: '被询问' }],
      open_threads: ['线索'],
      generated_at: '2026-12-06T16:52:22Z',
      stale: false,
    })

    const digest = await httpApi.getChapterSummary('1')
    const [url] = fetchMock.mock.calls.at(-1) as unknown as [string]
    expect(url).toContain('/api/chapters/1/summary')
    expect(digest?.chapter_id).toBe('1')
    expect(digest?.key_events).toEqual(['事件'])
    expect(digest?.characters).toEqual([{ name: '沈砚', change: '被询问' }])
    expect(digest?.stale).toBe(false)
  })

  it('404 转成 null，不当作错误', async () => {
    stubFetch({ detail: '该章节还没有摘要，请先分析该章节' }, { ok: false, status: 404, statusText: 'Not Found' })

    await expect(httpApi.getChapterSummary('2')).resolves.toBeNull()
  })

  it('其他错误仍抛出后端 detail', async () => {
    stubFetch({ detail: '服务器内部错误' }, { ok: false, status: 500, statusText: 'Internal Server Error' })

    await expect(httpApi.getChapterSummary('1')).rejects.toThrow('服务器内部错误')
  })
})
