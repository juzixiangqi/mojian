/**
 * 后端响应 → 前端类型的边界映射。
 *
 * 契约文档没有写死的地方（id 类型、severity 取值、伏笔/时间线的字段名与形状），
 * 真实后端有自己的选择。这里集中做一次映射，让组件只依赖 types/api.ts 里的形状，
 * 后端侧的不一致全部收敛在这个文件里。每处映射都在注释里标了对应后端字段。
 */
import type {
  AnalysisCandidates,
  BatchAnalyzeJob,
  BatchJobResult,
  Book,
  Chapter,
  ChapterAnalysisStatus,
  ChapterDigest,
  ChapterSnapshot,
  CheckupChapterReport,
  CheckupReport,
  CheckupTopIssue,
  ChapterSummary,
  Character,
  CharacterFact,
  CharacterRelation,
  CharacterSummary,
  Citation,
  Foreshadowing,
  ForeshadowingInput,
  ForeshadowingPatch,
  ForeshadowStatus,
  Issue,
  IssueEvidence,
  IssueSeverity,
  IssueStatus,
  IssueType,
  Job,
  JobProgress,
  JobStatus,
  QueryResponse,
  ResourceBalance,
  Setting,
  SettingDraft,
  TimelineEvent,
  ImportPreview,
  ImportResult,
  ImportJob,
  ImportJobStart,
} from '../types/api'

/** 后端 id 是整数，前端类型统一用字符串 */
export function asId(value: number | string | null | undefined): string {
  return value === null || value === undefined ? '' : String(value)
}

export interface BackendBook {
  id: number
  title: string
  created_at: string
  updated_at: string
}

export interface BackendChapter {
  id: number
  book_id: number
  title: string
  sort_order: number
  word_count: number
  updated_at: string
  content?: string
}

export interface BackendEvidence {
  chapter_id: number
  quote: string
  note?: string
}

export interface BackendIssue {
  id: number
  chapter_id: number
  type: string
  severity: string
  start_offset: number
  end_offset: number
  excerpt: string
  message: string
  evidence: BackendEvidence[] | null
  status: string
}

export interface BackendJob {
  id: number
  status: string
  /** 后端已把进度改成对象：单章 total=1，批量按章节计数 */
  progress: {
    total: number
    completed: number
    failed: number
    current_chapter_id: number | null
    current_chapter_title: string | null
    issues_found: number
  } | null
  message?: string
  /** 批量任务完成/取消后的汇总；单章任务另有形状 */
  result?: unknown
  type?: string
}

export interface BackendAnalysisCandidateChapter {
  id: number
  title: string
  sort_order: number
  word_count: number
  analyzed_at: string | null
  content_changed: boolean
}

export interface BackendAnalysisCandidates {
  total: number
  candidates: number
  chapters: BackendAnalysisCandidateChapter[]
}

export interface BackendBatchAnalyzeJob {
  job_id: number
  total: number
  skipped: number
}

export interface BackendChapterDigest {
  chapter_id: number
  book_id: number
  summary: string
  key_events: string[]
  characters: { name: string; change: string }[]
  open_threads: string[]
  generated_at: string
  stale: boolean
}

export interface BackendCheckupTopIssue {
  id: number
  type: string
  severity: string
  message: string
  excerpt: string
  start_offset: number
  end_offset: number
  status: string
  chapter_id?: number
  chapter_title?: string
}

export interface BackendCheckupChapter {
  chapter_id: number
  title: string
  sort_order: number
  word_count: number
  analysis_status: string
  analyzed_at: string | null
  open_issues: number
  by_severity: Record<string, number>
  by_type: Record<string, number>
  summary?: string | null
  summary_stale?: boolean
  top_issues: BackendCheckupTopIssue[]
}

export interface BackendCheckupReport {
  book_id: number
  generated_at: string
  summary: {
    total_chapters: number
    analyzed: number
    stale: number
    unanalyzed: number
    open_issues: number
    by_severity: Record<string, number>
    by_type: Record<string, number>
  }
  chapters: BackendCheckupChapter[]
  top_issues: BackendCheckupTopIssue[]
}

export interface BackendFact {
  id: number
  subject_id: number
  attribute: string
  value: string
  valid_from_chapter: number
  valid_to_chapter: number | null
  source_chapter_id: number | null
  source_excerpt?: string
}

export interface BackendRelation {
  id: number
  book_id: number
  from_character_id: number
  to_character_id: number
  from_name: string
  to_name: string
  label: string
  description?: string
  valid_from_chapter?: number
  source_chapter_id?: number | null
  source_excerpt?: string
}

export interface BackendCharacter {
  id: number
  book_id: number
  name: string
  aliases: string[]
  description: string
  facts?: BackendFact[]
  relations?: BackendRelation[]
  appearances?: { chapter_id: number; title: string; sort_order: number }[]
}

export interface BackendSetting {
  id: number
  book_id: number
  name: string
  type: string
  keys: string[]
  content: string
}

export interface BackendSettingDraft {
  name: string
  type: string
  keys?: string[]
  content?: string
}

export interface BackendForeshadow {
  id: number
  book_id: number
  title: string
  description: string
  planted_chapter_id: number | null
  planted_excerpt: string
  expected_payoff: string
  progress_notes: string
  status: string
  created_at: string
  updated_at: string
}

export interface BackendTimelineGroup {
  chapter_id: number
  chapter_title: string
  sort_order: number
  events: {
    id: number
    chapter_id: number
    story_time_label: string
    description: string
    sort_key: number
    /** 后端唯一命中同章未处理的 timeline issue 时给出，否则省略或为 null */
    issue_id?: number | null
    /** 用于匹配 issue 的证据句 */
    evidence_quote?: string
  }[]
}

export interface BackendQuery {
  answer: string
  citations: { chapter_id: number; start_offset: number; end_offset: number; excerpt: string }[]
}

/** GET /books/{id}/resources 与 /characters/{id}/resources 的单项 */
export interface BackendResourceFlow {
  id: number
  chapter_id: number
  chapter_title: string
  chapter_sort_order: number
  delta: number
  unit: string
  reason: string
  evidence_quote: string
  created_at: string
}

export interface BackendResource {
  holder_type: string
  holder_id: number
  holder_name: string
  item: string
  unit: string
  balance: number
  latest_chapter_id: number | null
  latest_chapter_title: string
  latest_chapter_sort_order: number | null
  latest_evidence: string
  flows: BackendResourceFlow[]
}

/** 快照接口里的人物事实比人物详情多一段来源摘录 */
export interface BackendSnapshotFact {
  id: number
  attribute: string
  value: string
  valid_from_chapter: number
  valid_to_chapter: number | null
  source_chapter_id: number | null
  source_excerpt?: string
}

export interface BackendSnapshotCharacter {
  id: number
  name: string
  aliases: string[]
  description: string
  facts?: BackendSnapshotFact[]
}

export interface BackendSnapshotForeshadow {
  id: number
  title: string
  description: string
  status: string
  expected_payoff: string
  planted_chapter_id: number | null
}

/** GET /chapters/{id}/snapshot 与 GET /books/{id}/state 共用 */
export interface BackendSnapshot {
  book_id: number
  chapter_id: number
  chapter_sort_order: number
  generated_at: string
  characters: BackendSnapshotCharacter[]
  relations: BackendRelation[]
  resources: BackendResource[]
  foreshadowings: BackendSnapshotForeshadow[]
  issues: { total: number; by_type: Record<string, number>; by_severity: Record<string, number> }
  source?: string
}

export interface BackendImportChapter {
  index: number
  title: string
  char_count: number
  preview: string
}

export interface BackendImportPreview {
  encoding: string
  encoding_fallback: boolean
  total_chars: number
  suggested_title: string
  chapters: BackendImportChapter[]
  warnings: string[]
}

export interface BackendImportResult {
  book_id: number
  chapters_created: number
  total_chars: number
  index_status: string
  warnings: string[]
}

export interface BackendImportJobStart {
  job_id: number
  total: number
  encoding: string
  suggested_title: string
  warnings: string[]
}

/** 后端 severity 为 error | warning | info，前端按 高/中/低 展示 */
function mapSeverity(raw: string): IssueSeverity {
  if (raw === 'error') return 'high'
  if (raw === 'warning') return 'medium'
  return 'low'
}

/** 后端任务状态：pending | running | done | error（早期版本用过 queued），前端统一按 pending 处理 */
function mapJobStatus(raw: string): JobStatus {
  if (raw === 'queued' || raw === 'pending') return 'pending'
  if (raw === 'running' || raw === 'done' || raw === 'error' || raw === 'canceled') return raw
  return 'pending'
}

/** 后端伏笔状态：planted | advancing | paid_off | abandoned */
const FORESHADOW_STATUS_FROM_BACKEND: Record<string, ForeshadowStatus> = {
  planted: 'open',
  advancing: 'in_progress',
  paid_off: 'resolved',
  abandoned: 'forgotten',
}

const FORESHADOW_STATUS_TO_BACKEND: Record<ForeshadowStatus, string> = {
  open: 'planted',
  in_progress: 'advancing',
  resolved: 'paid_off',
  forgotten: 'abandoned',
}

export function mapBook(raw: BackendBook): Book {
  return { id: asId(raw.id), title: raw.title, created_at: raw.created_at, updated_at: raw.updated_at }
}

export function mapChapterSummary(raw: BackendChapter): ChapterSummary {
  return {
    id: asId(raw.id),
    book_id: asId(raw.book_id),
    title: raw.title,
    sort_order: raw.sort_order,
    word_count: raw.word_count,
    updated_at: raw.updated_at,
  }
}

export function mapChapter(raw: BackendChapter): Chapter {
  return { ...mapChapterSummary(raw), content: raw.content ?? '' }
}

/** 章节摘要：数组与人物变化兜底，id 转字符串 */
export function mapChapterDigest(raw: BackendChapterDigest): ChapterDigest {
  return {
    chapter_id: asId(raw.chapter_id),
    book_id: asId(raw.book_id),
    summary: raw.summary ?? '',
    key_events: raw.key_events ?? [],
    characters: (raw.characters ?? []).map((character) => ({
      name: character.name ?? '',
      change: character.change ?? '',
    })),
    open_threads: raw.open_threads ?? [],
    generated_at: raw.generated_at ?? '',
    stale: Boolean(raw.stale),
  }
}

export function mapIssue(raw: BackendIssue): Issue {
  const evidence: IssueEvidence[] = (raw.evidence ?? []).map((item) => ({
    chapter_id: asId(item.chapter_id),
    // 后端证据字段叫 quote
    excerpt: item.quote,
    note: item.note,
  }))
  return {
    id: asId(raw.id),
    chapter_id: asId(raw.chapter_id),
    type: raw.type as IssueType,
    severity: mapSeverity(raw.severity),
    start_offset: raw.start_offset,
    end_offset: raw.end_offset,
    excerpt: raw.excerpt,
    message: raw.message,
    evidence,
    status: raw.status as IssueStatus,
  }
}

export function mapJobProgress(raw: BackendJob['progress']): JobProgress {
  return {
    total: raw?.total ?? 0,
    completed: raw?.completed ?? 0,
    failed: raw?.failed ?? 0,
    current_chapter_id: raw?.current_chapter_id == null ? null : asId(raw.current_chapter_id),
    current_chapter_title: raw?.current_chapter_title || null,
    issues_found: raw?.issues_found ?? 0,
  }
}

/** 只有批量任务才有 failures + completed 的汇总；单章结果不当批量解析 */
export function mapBatchJobResult(raw: unknown): BatchJobResult | null {
  if (!raw || typeof raw !== 'object') return null
  const data = raw as Record<string, unknown>
  if (!Array.isArray(data.failures) || typeof data.completed !== 'number') return null
  return {
    total: Number(data.total ?? 0),
    completed: Number(data.completed ?? 0),
    failed: Number(data.failed ?? 0),
    issues_found: Number(data.issues_found ?? 0),
    failures: data.failures.map((item) => {
      const failure = (item ?? {}) as Record<string, unknown>
      return {
        chapter_id: failure.chapter_id == null ? '' : asId(failure.chapter_id as number),
        title: String(failure.title ?? ''),
        error: String(failure.error ?? ''),
      }
    }),
    elapsed_seconds: Number(data.elapsed_seconds ?? 0),
  }
}

export function mapJob(raw: BackendJob): Job {
  return {
    status: mapJobStatus(raw.status),
    progress: mapJobProgress(raw.progress),
    message: raw.message,
    result: mapBatchJobResult(raw.result),
  }
}

export function mapBatchAnalyzeJob(raw: BackendBatchAnalyzeJob): BatchAnalyzeJob {
  return {
    job_id: asId(raw.job_id),
    total: raw.total ?? 0,
    skipped: raw.skipped ?? 0,
  }
}

export function mapImportJobStart(raw: BackendImportJobStart): ImportJobStart {
  return {
    job_id: asId(raw.job_id),
    total: raw.total ?? 0,
    encoding: raw.encoding ?? '',
    suggested_title: raw.suggested_title ?? '',
    warnings: raw.warnings ?? [],
  }
}

/** 导入任务复用 /jobs/{id}，result 形状与同步导入一致 */
export function mapImportJob(raw: BackendJob): ImportJob {
  const result =
    raw.result && typeof raw.result === 'object'
      ? mapImportResult(raw.result as BackendImportResult)
      : null
  return {
    status: mapJobStatus(raw.status),
    progress: mapJobProgress(raw.progress),
    message: raw.message,
    result,
  }
}

export function mapAnalysisCandidates(raw: BackendAnalysisCandidates): AnalysisCandidates {
  const chapters = (raw.chapters ?? []).map((chapter) => ({
    id: asId(chapter.id),
    title: chapter.title ?? '',
    sort_order: chapter.sort_order ?? 0,
    word_count: chapter.word_count ?? 0,
    analyzed_at: chapter.analyzed_at || null,
    content_changed: Boolean(chapter.content_changed),
  }))
  return {
    total: raw.total ?? chapters.length,
    candidates: raw.candidates ?? chapters.filter((chapter) => chapter.content_changed).length,
    chapters,
  }
}

/** 体检报告的严重度计数：后端 error/warning/info → 高/中/低，三键齐全 */
function mapCheckupSeverityCounts(raw: Record<string, number> | undefined): Record<IssueSeverity, number> {
  return {
    high: raw?.error ?? 0,
    medium: raw?.warning ?? 0,
    low: raw?.info ?? 0,
  }
}

/** 类型计数保持稀疏，丢掉 0 值以贴近后端语义 */
function mapCheckupTypeCounts(raw: Record<string, number> | undefined): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const [type, count] of Object.entries(raw ?? {})) {
    if (count > 0) counts[type] = count
  }
  return counts
}

function mapCheckupStatus(raw: string): ChapterAnalysisStatus {
  if (raw === 'stale' || raw === 'unanalyzed') return raw
  return 'analyzed'
}

function mapCheckupIssue(raw: BackendCheckupTopIssue): CheckupTopIssue {
  return {
    id: asId(raw.id),
    type: raw.type,
    severity: mapSeverity(raw.severity),
    message: raw.message ?? '',
    excerpt: raw.excerpt ?? '',
    start_offset: raw.start_offset ?? 0,
    end_offset: raw.end_offset ?? 0,
    status: (raw.status as IssueStatus) || 'open',
    chapter_id: raw.chapter_id == null ? undefined : asId(raw.chapter_id),
    chapter_title: raw.chapter_title || undefined,
  }
}

/** 体检报告：保持后端 top_issues 顺序，不做二次排序 */
export function mapCheckupReport(raw: BackendCheckupReport): CheckupReport {
  return {
    book_id: asId(raw.book_id),
    generated_at: raw.generated_at ?? '',
    summary: {
      total_chapters: raw.summary?.total_chapters ?? 0,
      analyzed: raw.summary?.analyzed ?? 0,
      stale: raw.summary?.stale ?? 0,
      unanalyzed: raw.summary?.unanalyzed ?? 0,
      open_issues: raw.summary?.open_issues ?? 0,
      by_severity: mapCheckupSeverityCounts(raw.summary?.by_severity),
      by_type: mapCheckupTypeCounts(raw.summary?.by_type),
    },
    chapters: (raw.chapters ?? []).map(
      (chapter): CheckupChapterReport => ({
        chapter_id: asId(chapter.chapter_id),
        title: chapter.title ?? '',
        sort_order: chapter.sort_order ?? 0,
        word_count: chapter.word_count ?? 0,
        analysis_status: mapCheckupStatus(chapter.analysis_status),
        analyzed_at: chapter.analyzed_at || null,
        open_issues: chapter.open_issues ?? 0,
        by_severity: mapCheckupSeverityCounts(chapter.by_severity),
        by_type: mapCheckupTypeCounts(chapter.by_type),
        summary: chapter.summary || null,
        summary_stale: Boolean(chapter.summary_stale),
        top_issues: (chapter.top_issues ?? []).map(mapCheckupIssue),
      }),
    ),
    top_issues: (raw.top_issues ?? []).map(mapCheckupIssue),
  }
}

export function mapFact(raw: BackendFact): CharacterFact {
  return {
    id: asId(raw.id),
    character_id: asId(raw.subject_id),
    attribute: raw.attribute,
    value: raw.value,
    valid_from_chapter: raw.valid_from_chapter,
    valid_to_chapter: raw.valid_to_chapter,
    // 后端允许为空（手工创建的事实没有来源章节）
    source_chapter_id: asId(raw.source_chapter_id),
  }
}

export function mapCharacterSummary(raw: BackendCharacter): CharacterSummary {
  return {
    id: asId(raw.id),
    book_id: asId(raw.book_id),
    name: raw.name,
    aliases: raw.aliases ?? [],
    // 后端没有 role 字段
    role: '',
    description: raw.description ?? '',
    // 出场章节只在详情接口的 appearances 里返回
    appearance_chapter_ids: [],
  }
}

export function mapRelation(raw: BackendRelation): CharacterRelation {
  return {
    id: asId(raw.id),
    book_id: asId(raw.book_id),
    from_character_id: asId(raw.from_character_id),
    from_name: raw.from_name,
    to_character_id: asId(raw.to_character_id),
    to_name: raw.to_name,
    label: raw.label ?? '',
    description: raw.description ?? '',
    valid_from_chapter: raw.valid_from_chapter ?? 0,
    source_chapter_id: asId(raw.source_chapter_id),
    source_excerpt: raw.source_excerpt ?? '',
  }
}

export function mapCharacter(raw: BackendCharacter): Character {
  return {
    ...mapCharacterSummary(raw),
    facts: (raw.facts ?? []).map(mapFact),
    relations: (raw.relations ?? []).map(mapRelation),
    appearance_chapter_ids: (raw.appearances ?? []).map((item) => asId(item.chapter_id)),
  }
}

export function mapSetting(raw: BackendSetting): Setting {
  return {
    id: asId(raw.id),
    book_id: asId(raw.book_id),
    name: raw.name,
    type: raw.type,
    keys: raw.keys ?? [],
    content: raw.content ?? '',
  }
}

const SETTING_DRAFT_TYPES = new Set(['faction', 'location', 'item', 'system', 'other'])

/** AI 整理结果：非法类型回落到 other，空名称交给上层过滤 */
export function mapSettingDraft(raw: BackendSettingDraft): SettingDraft {
  const type = SETTING_DRAFT_TYPES.has(raw.type) ? raw.type : 'other'
  return {
    name: (raw.name ?? '').trim(),
    type,
    keys: Array.isArray(raw.keys) ? raw.keys.map((key) => String(key).trim()).filter(Boolean) : [],
    content: raw.content ?? '',
  }
}

export function mapForeshadowing(raw: BackendForeshadow): Foreshadowing {
  return {
    id: asId(raw.id),
    book_id: asId(raw.book_id),
    title: raw.title,
    status: FORESHADOW_STATUS_FROM_BACKEND[raw.status] ?? 'open',
    planted_chapter_id: asId(raw.planted_chapter_id),
    planted_excerpt: raw.planted_excerpt ?? '',
    // 后端字段叫 expected_payoff
    planned_payoff: raw.expected_payoff ?? '',
    // 后端不返回关联线索
    related_clues: [],
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  }
}

export function toForeshadowingBody(input: ForeshadowingInput | ForeshadowingPatch): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (input.title !== undefined) body.title = input.title
  if (input.planted_chapter_id !== undefined) {
    body.planted_chapter_id = input.planted_chapter_id ? Number(input.planted_chapter_id) : null
  }
  if (input.planted_excerpt !== undefined) body.planted_excerpt = input.planted_excerpt
  if (input.planned_payoff !== undefined) body.expected_payoff = input.planned_payoff
  if (input.status !== undefined) body.status = FORESHADOW_STATUS_TO_BACKEND[input.status]
  return body
}

/**
 * 后端按章节分组返回时间线，事件没有标题、也没有字符偏移。
 * 这里摊平成事件列表：标题留空（面板只展示 description），
 * issue_id 统一成 string | null，用于面板按事件标红与定位。
 */
export function mapTimeline(groups: BackendTimelineGroup[]): TimelineEvent[] {
  const events: TimelineEvent[] = []
  for (const group of groups) {
    for (const event of group.events) {
      events.push({
        id: asId(event.id),
        book_id: '',
        chapter_id: asId(event.chapter_id),
        title: '',
        description: event.description,
        story_time: event.story_time_label,
        order: event.sort_key,
        issue_id: event.issue_id === null || event.issue_id === undefined ? null : asId(event.issue_id),
        evidence_quote: event.evidence_quote,
      })
    }
  }
  return events
}

export function mapQuery(raw: BackendQuery): QueryResponse {
  const citations: Citation[] = (raw.citations ?? []).map((item) => ({
    chapter_id: asId(item.chapter_id),
    start_offset: item.start_offset,
    end_offset: item.end_offset,
    excerpt: item.excerpt,
  }))
  return { answer: raw.answer, citations }
}

/** 资源余额：余额与流水都用数字直传，id 统一转字符串 */
export function mapResource(raw: BackendResource): ResourceBalance {
  return {
    holder_type: raw.holder_type === 'setting' ? 'setting' : 'character',
    holder_id: asId(raw.holder_id),
    holder_name: raw.holder_name || '未知',
    item: raw.item,
    unit: raw.unit ?? '',
    balance: Number(raw.balance ?? 0),
    latest_chapter_id: asId(raw.latest_chapter_id),
    latest_chapter_title: raw.latest_chapter_title ?? '',
    latest_chapter_sort_order: raw.latest_chapter_sort_order ?? 0,
    latest_evidence: raw.latest_evidence ?? '',
    flows: (raw.flows ?? []).map((flow) => ({
      id: asId(flow.id),
      chapter_id: asId(flow.chapter_id),
      chapter_title: flow.chapter_title ?? '',
      chapter_sort_order: flow.chapter_sort_order ?? 0,
      delta: Number(flow.delta ?? 0),
      unit: flow.unit ?? '',
      reason: flow.reason ?? '',
      evidence_quote: flow.evidence_quote ?? '',
      created_at: flow.created_at ?? '',
    })),
  }
}

/** 章节状态：快照与即时计算形状一致，靠 source 区分来源 */
export function mapSnapshot(raw: BackendSnapshot): ChapterSnapshot {  return {
    source: raw.source === 'computed' ? 'computed' : 'snapshot',
    book_id: asId(raw.book_id),
    chapter_id: asId(raw.chapter_id),
    chapter_sort_order: raw.chapter_sort_order,
    generated_at: raw.generated_at ?? '',
    characters: (raw.characters ?? []).map((character) => ({
      id: asId(character.id),
      name: character.name,
      aliases: character.aliases ?? [],
      description: character.description ?? '',
      facts: (character.facts ?? []).map((fact) => ({
        id: asId(fact.id),
        attribute: fact.attribute,
        value: fact.value,
        valid_from_chapter: fact.valid_from_chapter,
        valid_to_chapter: fact.valid_to_chapter,
        source_chapter_id: asId(fact.source_chapter_id),
        source_excerpt: fact.source_excerpt ?? '',
      })),
    })),
    relations: (raw.relations ?? []).map(mapRelation),
    resources: (raw.resources ?? []).map(mapResource),
    foreshadowings: (raw.foreshadowings ?? []).map((item) => ({
      id: asId(item.id),
      title: item.title,
      description: item.description ?? '',
      status: FORESHADOW_STATUS_FROM_BACKEND[item.status] ?? 'open',
      planned_payoff: item.expected_payoff ?? '',
      planted_chapter_id: asId(item.planted_chapter_id),
    })),
    issues: {
      total: raw.issues?.total ?? 0,
      by_type: raw.issues?.by_type ?? {},
      by_severity: raw.issues?.by_severity ?? {},
    },
  }
}

/** TXT 导入预览：章节序号与字数原样保留，缺省数组兜底 */
export function mapImportPreview(raw: BackendImportPreview): ImportPreview {
  return {
    encoding: raw.encoding ?? '',
    encoding_fallback: Boolean(raw.encoding_fallback),
    total_chars: raw.total_chars ?? 0,
    suggested_title: raw.suggested_title ?? '',
    chapters: (raw.chapters ?? []).map((chapter) => ({
      index: chapter.index,
      title: chapter.title ?? '',
      char_count: chapter.char_count ?? 0,
      preview: chapter.preview ?? '',
    })),
    warnings: raw.warnings ?? [],
  }
}

/** 导入结果：book_id 从数字转字符串，index_status 原样透传 */
export function mapImportResult(raw: BackendImportResult): ImportResult {
  return {
    book_id: asId(raw.book_id),
    chapters_created: raw.chapters_created ?? 0,
    total_chars: raw.total_chars ?? 0,
    index_status: raw.index_status ?? '',
    warnings: raw.warnings ?? [],
  }
}
