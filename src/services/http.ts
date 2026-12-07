/**
 * HTTP 实现：Base 为 ${VITE_API_BASE}/api，JSON 交互。
 * 后端（FastAPI）的字段名、枚举与 id 类型和契约不完全一致，
 * 统一在 services/adapters.ts 里转换，本文件只负责路径、方法与解析。
 */
import type {
  AnalysisCandidates,
  AnalyzeJob,
  BatchAnalyzeJob,
  Book,
  CancelJobResult,
  Chapter,
  ChapterDigest,
  ChapterSnapshot,
  ChapterSummary,
  CheckupReport,
  Character,
  CharacterFact,
  CharacterFactInput,
  CharacterFactPatch,
  CharacterPatch,
  CharacterRelation,
  CharacterSummary,
  CreateBookInput,
  CreateChapterInput,
  Foreshadowing,
  ForeshadowingInput,
  ForeshadowingPatch,
  ForeshadowStatus,
  ImportPreview,
  ImportResult,
  ImportJob,
  ImportJobStart,
  Issue,
  IssueStatus,
  Job,
  MemoryContext,
  QueryResponse,
  ResourceBalance,
  ResumeJobResult,
  SaveContentResult,
  Setting,
  SettingDraft,
  SettingInput,
  SettingPatch,
  TimelineEvent,
} from '../types/api'
import type { MoJianApi } from './api'
import { ChapterConflictError } from './errors'
import {
  mapAnalysisCandidates,
  mapBatchAnalyzeJob,
  mapBook,
  mapChapter,
  mapChapterDigest,
  mapChapterSummary,
  mapCharacter,
  mapCharacterSummary,
  mapCheckupReport,
  mapFact,
  mapForeshadowing,
  mapImportPreview,
  mapImportResult,
  mapImportJob,
  mapImportJobStart,
  mapIssue,
  mapJob,
  mapQuery,
  mapRelation,
  mapResource,
  mapSetting,
  mapSettingDraft,
  mapSnapshot,
  mapTimeline,
  toForeshadowingBody,
  type BackendAnalysisCandidates,
  type BackendBatchAnalyzeJob,
  type BackendBook,
  type BackendChapter,
  type BackendChapterDigest,
  type BackendCharacter,
  type BackendCheckupReport,
  type BackendFact,
  type BackendForeshadow,
  type BackendImportPreview,
  type BackendImportJobStart,
  type BackendImportResult,
  type BackendIssue,
  type BackendJob,
  type BackendQuery,
  type BackendRelation,
  type BackendResource,
  type BackendSetting,
  type BackendSettingDraft,
  type BackendSnapshot,
  type BackendTimelineGroup,
} from './adapters'

/** 后端 API 前缀，插件宿主查 /plugins 也复用它 */
export const API_BASE = `${import.meta.env.VITE_API_BASE ?? ''}/api`

const base = API_BASE

/** 后端错误统一是 {detail: string}，取其文本；否则退回状态码 */
async function toErrorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => '')
  try {
    const data = JSON.parse(text) as { detail?: unknown }
    if (typeof data.detail === 'string' && data.detail) return data.detail
  } catch {
    // 非 JSON 响应体，走下面的兜底
  }
  return `${response.status} ${response.statusText}${text ? `：${text.slice(0, 200)}` : ''}`
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  if (!response.ok) throw new Error(await toErrorMessage(response))
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

function post<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
}

function patch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'PATCH', body: JSON.stringify(body) })
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

export const httpApi: MoJianApi = {
  listBooks: async (): Promise<Book[]> => (await request<BackendBook[]>('/books')).map(mapBook),
  createBook: async (input: CreateBookInput) => mapBook(await post<BackendBook>('/books', input)),

  listChapters: async (bookId: string): Promise<ChapterSummary[]> =>
    (await request<BackendChapter[]>(`/books/${bookId}/chapters`)).map(mapChapterSummary),
  createChapter: async (bookId: string, input: CreateChapterInput) =>
    mapChapterSummary(await post<BackendChapter>(`/books/${bookId}/chapters`, input)),
  getChapter: async (chapterId: string): Promise<Chapter> =>
    mapChapter(await request<BackendChapter>(`/chapters/${chapterId}`)),
  getChapterSummary: async (chapterId: string): Promise<ChapterDigest | null> => {
    const response = await fetch(`${base}/chapters/${chapterId}/summary`)
    // 分析前没有摘要：404 不是错误，交给账本显示空状态
    if (response.status === 404) return null
    if (!response.ok) throw new Error(await toErrorMessage(response))
    return mapChapterDigest((await response.json()) as BackendChapterDigest)
  },
  saveChapterContent: async (chapterId: string, content: string, baseUpdatedAt?: string | null) => {
    const body: { content: string; base_updated_at?: string } = { content }
    if (baseUpdatedAt) body.base_updated_at = baseUpdatedAt

    const response = await fetch(`${base}/chapters/${chapterId}/content`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

    // 409 表示版本冲突：带上服务器当前版本，交给上层提示，不当作普通错误
    if (response.status === 409) {
      const data = (await response.json().catch(() => ({}))) as {
        detail?: string
        current_updated_at?: string | null
      }
      throw new ChapterConflictError(data.detail ?? '章节已被其他窗口修改', data.current_updated_at ?? null)
    }
    if (!response.ok) throw new Error(await toErrorMessage(response))
    return (await response.json()) as SaveContentResult
  },

  analyzeChapter: async (chapterId: string): Promise<AnalyzeJob> => {
    const raw = await post<{ job_id: number }>(`/chapters/${chapterId}/analyze`)
    return { job_id: String(raw.job_id) }
  },
  getJob: async (jobId: string): Promise<Job> => mapJob(await request<BackendJob>(`/jobs/${jobId}`)),
  listIssues: async (chapterId: string): Promise<Issue[]> =>
    (await request<BackendIssue[]>(`/chapters/${chapterId}/issues`)).map(mapIssue),
  updateIssueStatus: async (issueId: string, status: IssueStatus) =>
    mapIssue(await patch<BackendIssue>(`/issues/${issueId}`, { status })),

  listCharacters: async (bookId: string): Promise<CharacterSummary[]> =>
    (await request<BackendCharacter[]>(`/books/${bookId}/characters`)).map(mapCharacterSummary),
  getCharacter: async (characterId: string): Promise<Character> =>
    mapCharacter(await request<BackendCharacter>(`/characters/${characterId}`)),
  getCharacterFacts: async (characterId: string, asOfChapter: number): Promise<CharacterFact[]> =>
    (await request<BackendFact[]>(`/characters/${characterId}/facts${query({ as_of_chapter: asOfChapter })}`)).map(
      mapFact,
    ),
  listRelations: async (bookId: string): Promise<CharacterRelation[]> =>
    (await request<BackendRelation[]>(`/books/${bookId}/relations`)).map(mapRelation),
  // 后端人物没有 role 列，patch 里的 role 会被忽略
  updateCharacter: async (characterId: string, body: CharacterPatch) =>
    mapCharacter(await patch<BackendCharacter>(`/characters/${characterId}`, body)),
  addCharacterFact: async (characterId: string, input: CharacterFactInput) =>
    mapFact(await post<BackendFact>(`/characters/${characterId}/facts`, input)),
  updateCharacterFact: async (factId: string, body: CharacterFactPatch) =>
    mapFact(await patch<BackendFact>(`/facts/${factId}`, body)),
  deleteCharacterFact: async (factId: string): Promise<void> => {
    await request<void>(`/facts/${factId}`, { method: 'DELETE' })
  },

  listSettings: async (bookId: string): Promise<Setting[]> =>
    (await request<BackendSetting[]>(`/books/${bookId}/settings`)).map(mapSetting),
  createSetting: async (bookId: string, input: SettingInput) =>
    mapSetting(await post<BackendSetting>(`/books/${bookId}/settings`, input)),
  updateSetting: async (settingId: string, body: SettingPatch) =>
    mapSetting(await patch<BackendSetting>(`/settings/${settingId}`, body)),
  deleteSetting: async (settingId: string): Promise<void> => {
    await request<void>(`/settings/${settingId}`, { method: 'DELETE' })
  },
  organizeSettings: async (bookId: string, text: string): Promise<SettingDraft[]> => {
    const raw = await post<{ items: BackendSettingDraft[] }>(`/books/${bookId}/settings/organize`, { text })
    return (raw.items ?? []).map(mapSettingDraft).filter((item) => item.name)
  },

  listForeshadowings: async (bookId: string, status?: ForeshadowStatus): Promise<Foreshadowing[]> => {
    // 后端用 planted/advancing/paid_off/abandoned，需要反向映射后再拼查询参数
    const backendStatus = status ? toForeshadowingBody({ status }).status : undefined
    const raw = await request<BackendForeshadow[]>(
      `/books/${bookId}/foreshadowings${query({ status: backendStatus as string | undefined })}`,
    )
    return raw.map(mapForeshadowing)
  },
  createForeshadowing: async (bookId: string, input: ForeshadowingInput) =>
    mapForeshadowing(await post<BackendForeshadow>(`/books/${bookId}/foreshadowings`, toForeshadowingBody(input))),
  updateForeshadowing: async (foreshadowingId: string, body: ForeshadowingPatch) =>
    mapForeshadowing(
      await patch<BackendForeshadow>(`/foreshadowings/${foreshadowingId}`, toForeshadowingBody(body)),
    ),

  getTimeline: async (bookId: string): Promise<TimelineEvent[]> =>
    mapTimeline(await request<BackendTimelineGroup[]>(`/books/${bookId}/timeline`)),
  query: async (bookId: string, question: string): Promise<QueryResponse> =>
    mapQuery(await post<BackendQuery>(`/books/${bookId}/query`, { question })),
  getMemoryContext: async (
    bookId: string,
    chapterId: string,
    queryText?: string,
  ): Promise<MemoryContext> =>
    request<MemoryContext>(
      `/books/${bookId}/chapters/${chapterId}/memory-context${query({ query: queryText?.trim() || undefined })}`,
    ),

  listBookResources: async (bookId: string, asOfChapter?: number): Promise<ResourceBalance[]> =>
    (
      await request<BackendResource[]>(
        `/books/${bookId}/resources${query({ as_of_chapter: asOfChapter })}`,
      )
    ).map(mapResource),
  listCharacterResources: async (characterId: string, asOfChapter?: number): Promise<ResourceBalance[]> =>
    (
      await request<BackendResource[]>(
        `/characters/${characterId}/resources${query({ as_of_chapter: asOfChapter })}`,
      )
    ).map(mapResource),
  getChapterSnapshot: async (chapterId: string): Promise<ChapterSnapshot | null> => {
    const response = await fetch(`${base}/chapters/${chapterId}/snapshot`)
    // 分析前没有快照：不当作错误，交给调用方用 /state 兜底
    if (response.status === 404) return null
    if (!response.ok) throw new Error(await toErrorMessage(response))
    return mapSnapshot((await response.json()) as BackendSnapshot)
  },
  getBookState: async (bookId: string, atChapter: number): Promise<ChapterSnapshot> =>
    mapSnapshot(
      await request<BackendSnapshot>(`/books/${bookId}/state${query({ at_chapter: atChapter })}`),
    ),

  previewImport: async (file: File, options?: { encoding?: string }): Promise<ImportPreview> => {
    const form = new FormData()
    form.append('file', file)
    if (options?.encoding) form.append('encoding', options.encoding)
    // multipart 的 Content-Type（含 boundary）交给浏览器生成，不手动设置
    const response = await fetch(`${base}/import/preview`, { method: 'POST', body: form })
    if (!response.ok) throw new Error(await toErrorMessage(response))
    return mapImportPreview((await response.json()) as BackendImportPreview)
  },
  importBook: async (
    file: File,
    input: { title?: string; split: 'auto' | 'single'; encoding?: string },
  ): Promise<ImportResult> => {
    const form = new FormData()
    form.append('file', file)
    // 书名留空时交给后端的 suggested_title
    const title = input.title?.trim()
    if (title) form.append('title', title)
    form.append('split', input.split)
    if (input.encoding) form.append('encoding', input.encoding)
    const response = await fetch(`${base}/import`, { method: 'POST', body: form })
    if (!response.ok) throw new Error(await toErrorMessage(response))
    return mapImportResult((await response.json()) as BackendImportResult)
  },
  startImportJob: async (
    file: File,
    input: { title?: string; split: 'auto' | 'single'; encoding?: string },
  ): Promise<ImportJobStart> => {
    const form = new FormData()
    form.append('file', file)
    const title = input.title?.trim()
    if (title) form.append('title', title)
    form.append('split', input.split)
    if (input.encoding) form.append('encoding', input.encoding)
    const response = await fetch(`${base}/import/jobs`, { method: 'POST', body: form })
    if (!response.ok) throw new Error(await toErrorMessage(response))
    return mapImportJobStart((await response.json()) as BackendImportJobStart)
  },
  getImportJob: async (jobId: string): Promise<ImportJob> =>
    mapImportJob(await request<BackendJob>(`/jobs/${jobId}`)),
  resumeJob: async (jobId: string): Promise<ResumeJobResult> =>
    post<ResumeJobResult>(`/jobs/${jobId}/resume`),

  getAnalysisCandidates: async (bookId: string): Promise<AnalysisCandidates> =>
    mapAnalysisCandidates(
      await request<BackendAnalysisCandidates>(`/books/${bookId}/analysis-candidates`),
    ),
  startBatchAnalysis: async (
    bookId: string,
    input: { chapter_ids?: string[]; include_analyzed?: boolean },
  ): Promise<BatchAnalyzeJob> =>
    mapBatchAnalyzeJob(
      await post<BackendBatchAnalyzeJob>(`/books/${bookId}/analyze-batch`, {
        // 后端章节 id 是整数，前端契约是字符串
        chapter_ids: input.chapter_ids?.map((id) => Number(id)),
        include_analyzed: input.include_analyzed ?? false,
      }),
    ),
  cancelJob: async (jobId: string): Promise<CancelJobResult> =>
    post<CancelJobResult>(`/jobs/${jobId}/cancel`),

  getCheckupReport: async (bookId: string): Promise<CheckupReport> =>
    mapCheckupReport(await request<BackendCheckupReport>(`/books/${bookId}/checkup-report`)),
}
