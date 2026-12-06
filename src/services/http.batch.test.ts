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

function lastRequest(fetchMock: ReturnType<typeof stubFetch>): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit]
  return { url, init }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('全书体检 API', () => {
  it('候选章节走 GET，章节 id 转字符串', async () => {
    const fetchMock = stubFetch({
      total: 2,
      candidates: 1,
      chapters: [
        { id: 4, title: '第一章', sort_order: 1, word_count: 300, analyzed_at: null, content_changed: true },
        { id: 5, title: '第二章', sort_order: 2, word_count: 200, analyzed_at: '2026-01-01T00:00:00Z', content_changed: false },
      ],
    })

    const result = await httpApi.getAnalysisCandidates('1')
    const { url, init } = lastRequest(fetchMock)
    expect(url).toContain('/api/books/1/analysis-candidates')
    expect(init.method).toBeUndefined()
    expect(result.chapters.map((chapter) => chapter.id)).toEqual(['4', '5'])
    expect(result.chapters[0].analyzed_at).toBeNull()
  })

  it('开始批量分析：章节 id 转数字，include_analyzed 缺省 false', async () => {
    const fetchMock = stubFetch({ job_id: 17, total: 2, skipped: 0 })

    const job = await httpApi.startBatchAnalysis('1', { chapter_ids: ['4', '5'] })
    const { url, init } = lastRequest(fetchMock)
    expect(url).toContain('/api/books/1/analyze-batch')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ chapter_ids: [4, 5], include_analyzed: false })
    expect(job).toEqual({ job_id: '17', total: 2, skipped: 0 })
  })

  it('包含已分析章节时显式提交 include_analyzed=true', async () => {
    const fetchMock = stubFetch({ job_id: 18, total: 1, skipped: 0 })

    await httpApi.startBatchAnalysis('1', { chapter_ids: ['4'], include_analyzed: true })
    const { init } = lastRequest(fetchMock)
    expect(JSON.parse(String(init.body))).toEqual({ chapter_ids: [4], include_analyzed: true })
  })

  it('409 已有批量任务时把后端 detail 原样抛出', async () => {
    stubFetch(
      { detail: '该书已有进行中的批量分析任务（job_id=12），请等待完成或先取消' },
      { ok: false, status: 409, statusText: 'Conflict' },
    )

    await expect(httpApi.startBatchAnalysis('1', { chapter_ids: ['4'] })).rejects.toThrow(
      '该书已有进行中的批量分析任务（job_id=12）',
    )
  })

  it('取消任务走 POST /jobs/{id}/cancel', async () => {
    const fetchMock = stubFetch({ status: 'canceling' })

    const result = await httpApi.cancelJob('17')
    const { url, init } = lastRequest(fetchMock)
    expect(url).toContain('/api/jobs/17/cancel')
    expect(init.method).toBe('POST')
    expect(result.status).toBe('canceling')
  })
})
