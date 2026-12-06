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

describe('体检报告 API', () => {
  it('GET /books/{id}/checkup-report 并映射章节与条目 id', async () => {
    const fetchMock = stubFetch({
      book_id: 1,
      generated_at: '2026-12-07T10:00:00Z',
      summary: {
        total_chapters: 1,
        analyzed: 1,
        stale: 0,
        unanalyzed: 0,
        open_issues: 1,
        by_severity: { error: 1, warning: 0, info: 0 },
        by_type: { fact_conflict: 1 },
      },
      chapters: [
        {
          chapter_id: 4,
          title: '第一章',
          sort_order: 1,
          word_count: 300,
          analysis_status: 'analyzed',
          analyzed_at: '2026-12-01T00:00:00Z',
          open_issues: 1,
          by_severity: { error: 1 },
          by_type: { fact_conflict: 1 },
          top_issues: [
            { id: 9, type: 'fact_conflict', severity: 'error', message: 'x', excerpt: 'y', start_offset: 1, end_offset: 2, status: 'open' },
          ],
        },
      ],
      top_issues: [
        { id: 9, type: 'fact_conflict', severity: 'error', message: 'x', excerpt: 'y', start_offset: 1, end_offset: 2, status: 'open', chapter_id: 4, chapter_title: '第一章' },
      ],
    })

    const report = await httpApi.getCheckupReport('1')
    const [url, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit]
    expect(url).toContain('/api/books/1/checkup-report')
    expect(init.method).toBeUndefined()
    expect(report.book_id).toBe('1')
    expect(report.chapters[0].chapter_id).toBe('4')
    expect(report.top_issues[0].chapter_id).toBe('4')
    expect(report.summary.by_severity).toEqual({ high: 1, medium: 0, low: 0 })
  })

  it('书籍不存在时抛出后端 detail', async () => {
    stubFetch({ detail: '书籍不存在' }, { ok: false, status: 404, statusText: 'Not Found' })

    await expect(httpApi.getCheckupReport('999')).rejects.toThrow('书籍不存在')
  })
})
