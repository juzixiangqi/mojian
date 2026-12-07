import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpApi } from './http'

const file = () => new File(['第一章 测试\n正文内容'], '潮汐表.txt', { type: 'text/plain' })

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

function lastRequest(fetchMock: ReturnType<typeof stubFetch>): { url: string; init: RequestInit; form: FormData } {
  const [url, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit]
  return { url, init, form: init.body as FormData }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('TXT 导入 API', () => {
  it('预览用 FormData 上传文件，不手动设置 Content-Type', async () => {
    const fetchMock = stubFetch({
      encoding: 'utf-8',
      encoding_fallback: false,
      total_chars: 12,
      suggested_title: '潮汐表',
      chapters: [{ index: 1, title: '第一章 测试', char_count: 12, preview: '正文内容' }],
      warnings: [],
    })

    const preview = await httpApi.previewImport(file())

    const { url, init, form } = lastRequest(fetchMock)
    expect(url).toContain('/api/import/preview')
    expect(init.method).toBe('POST')
    // multipart 的 boundary 必须由浏览器生成
    expect(init.headers).toBeUndefined()
    expect(form).toBeInstanceOf(FormData)
    expect((form.get('file') as File).name).toBe('潮汐表.txt')
    expect(form.get('encoding')).toBeNull()
    expect(preview.chapters[0].title).toBe('第一章 测试')
    expect(preview.total_chars).toBe(12)
  })

  it('自动识别失败重试时把 encoding 一起提交', async () => {
    const fetchMock = stubFetch({
      encoding: 'gb18030',
      encoding_fallback: false,
      total_chars: 8,
      suggested_title: '潮汐表',
      chapters: [],
      warnings: [],
    })

    await httpApi.previewImport(file(), { encoding: 'gb18030' })

    const { form } = lastRequest(fetchMock)
    expect(form.get('encoding')).toBe('gb18030')
  })

  it('导入提交 title / split / encoding，book_id 转成字符串', async () => {
    const fetchMock = stubFetch({
      book_id: 12,
      chapters_created: 3,
      total_chars: 2400,
      index_status: 'fts_only',
      warnings: ['向量索引待补齐'],
    })

    const result = await httpApi.importBook(file(), { title: '雾港来信', split: 'auto', encoding: 'utf-8' })

    const { url, form } = lastRequest(fetchMock)
    expect(url).toContain('/api/import')
    expect(form.get('title')).toBe('雾港来信')
    expect(form.get('split')).toBe('auto')
    expect(form.get('encoding')).toBe('utf-8')
    expect(result.book_id).toBe('12')
    expect(result.chapters_created).toBe(3)
    expect(result.index_status).toBe('fts_only')
  })

  it('整篇作为一章时 split=single，空书名不提交 title', async () => {
    const fetchMock = stubFetch({
      book_id: 13,
      chapters_created: 1,
      total_chars: 100,
      index_status: 'fts_only',
      warnings: [],
    })

    await httpApi.importBook(file(), { title: '   ', split: 'single' })

    const { form } = lastRequest(fetchMock)
    expect(form.get('split')).toBe('single')
    expect(form.get('title')).toBeNull()
  })

  it('业务失败读后端 detail，不伪装成成功', async () => {
    stubFetch({ detail: '文件超过 10MB 上限' }, { ok: false, status: 400, statusText: 'Bad Request' })

    await expect(httpApi.previewImport(file())).rejects.toThrow('文件超过 10MB 上限')
  })

  it('长篇小说走分批导入任务，返回 job_id 与总章数', async () => {
    const fetchMock = stubFetch({
      job_id: 12,
      total: 1001,
      encoding: 'utf-8',
      suggested_title: '潮汐表',
      warnings: [],
    })

    const started = await httpApi.startImportJob(file(), {
      title: '潮汐表',
      split: 'auto',
    })

    const { url, form } = lastRequest(fetchMock)
    expect(url).toContain('/api/import/jobs')
    expect(form.get('title')).toBe('潮汐表')
    expect(form.get('split')).toBe('auto')
    expect(started.job_id).toBe('12')
    expect(started.total).toBe(1001)
  })

  it('轮询导入任务并把结果映射成导入结果', async () => {
    stubFetch({
      status: 'done',
      progress: {
        total: 1001,
        completed: 1001,
        failed: 0,
        current_chapter_id: null,
        current_chapter_title: null,
        issues_found: 0,
      },
      message: '导入完成',
      result: {
        book_id: 12,
        chapters_created: 1001,
        total_chars: 6893479,
        index_status: 'fts_only',
        warnings: [],
      },
    })

    const job = await httpApi.getImportJob('12')

    expect(job.status).toBe('done')
    expect(job.progress.completed).toBe(1001)
    expect(job.result?.book_id).toBe('12')
    expect(job.result?.chapters_created).toBe(1001)
  })

  it('中断后调用 resume 接口续跑', async () => {
    const fetchMock = stubFetch({ status: 'queued' })

    const result = await httpApi.resumeJob('12')

    const { url, init } = lastRequest(fetchMock)
    expect(url).toContain('/api/jobs/12/resume')
    expect(init.method).toBe('POST')
    expect(result.status).toBe('queued')
  })
})
