/**
 * API 契约 v1.0 的 TypeScript 定义，与后端一一对应。
 * 契约冻结：未经人工确认不得修改这里的字段形状。
 * 标注「假设」的字段为文档未给出细节、由前端补全的形状，见交付说明的假设清单。
 */

/** 书籍 */
export interface Book {
  id: string
  title: string
  created_at: string
  updated_at: string
}

export interface CreateBookInput {
  title: string
}

/** 章节列表项：不含正文 */
export interface ChapterSummary {
  id: string
  book_id: string
  title: string
  sort_order: number
  word_count: number
  updated_at: string
}

/** 章节详情：含正文。content 为纯文本，段落之间以 \n 分隔（假设） */
export interface Chapter extends ChapterSummary {
  content: string
}

/** 章节摘要里的人物变化 */
export interface ChapterDigestCharacter {
  name: string
  change: string
}

/**
 * GET /chapters/{id}/summary 的章节摘要。
 * 注意与列表项 ChapterSummary 区分：这里只有分析成功后才存在。
 */
export interface ChapterDigest {
  chapter_id: string
  book_id: string
  summary: string
  key_events: string[]
  characters: ChapterDigestCharacter[]
  open_threads: string[]
  generated_at: string
  /** 请求时实时判断：正文保存后为 true，重新分析才刷新 */
  stale: boolean
}

export interface CreateChapterInput {
  title: string
  sort_order: number
}

/** PUT /chapters/{id}/content 的响应 */
export interface SaveContentResult {
  word_count: number
  saved_at: string
  /** 本次保存产生的版本时间戳，作为下一次保存的 base_updated_at */
  updated_at?: string
  /** 检索索引重建结果；failed 只提示，不算保存失败 */
  reindex_status?: 'ok' | 'failed' | 'skipped'
}

/** POST /chapters/{id}/analyze 的响应 */
export interface AnalyzeJob {
  job_id: string
}

export type JobStatus = 'pending' | 'running' | 'done' | 'error' | 'canceled'

/** 任务进度：单章分析 total=1，批量分析按全书章节计数 */
export interface JobProgress {
  total: number
  completed: number
  failed: number
  current_chapter_id: string | null
  current_chapter_title: string | null
  issues_found: number
}

/** 批量分析里单章失败的记录 */
export interface BatchJobFailure {
  chapter_id: string
  title: string
  error: string
}

/** 批量任务完成或被取消时保留的已完成部分汇总 */
export interface BatchJobResult {
  total: number
  completed: number
  failed: number
  issues_found: number
  failures: BatchJobFailure[]
  elapsed_seconds: number
}

/** GET /jobs/{job_id} */
export interface Job {
  status: JobStatus
  progress: JobProgress
  message?: string
  /** 只有批量任务才有该汇总；单章任务为 null */
  result?: BatchJobResult | null
}

export type IssueType =
  | 'fact_conflict'
  | 'logic'
  | 'timeline'
  | 'repetition'
  | 'pov'
  | 'foreshadow_suggestion'
  | 'resource'

export type IssueStatus = 'open' | 'ignored' | 'dismissed_false_positive' | 'resolved'

/** 假设：severity 取值为 high | medium | low */
export type IssueSeverity = 'high' | 'medium' | 'low'

/** 假设：证据为「章节 + 原文摘录」，可选备注 */
export interface IssueEvidence {
  chapter_id: string
  excerpt: string
  note?: string
}

/** GET /chapters/{id}/issues */
export interface Issue {
  id: string
  chapter_id: string
  type: IssueType
  severity: IssueSeverity
  /** 相对章节正文（纯文本）的字符偏移，左闭右开 */
  start_offset: number
  end_offset: number
  excerpt: string
  message: string
  evidence: IssueEvidence[]
  status: IssueStatus
}

/** 人物事实：属性在某段时间内成立 */
export interface CharacterFact {
  id: string
  character_id: string
  attribute: string
  value: string
  /** 事实自第 N 章起成立（N 为章节序号，从 1 开始；假设） */
  valid_from_chapter: number
  /** 事实到第 N 章为止失效（含）；null 表示至今有效 */
  valid_to_chapter: number | null
  /** 事实来源章节，用于跳转正文 */
  source_chapter_id: string
}

/** GET /books/{id}/relations 与 GET /characters/{id} 里的 relations 共用同一形状 */
export interface CharacterRelation {
  id: string
  book_id: string
  from_character_id: string
  from_name: string
  to_character_id: string
  to_name: string
  /** 关系标签，画在人物图谱的边上 */
  label: string
  description: string
  valid_from_chapter: number
  /** 关系来源章节，用于跳转正文 */
  source_chapter_id: string
  source_excerpt: string
}

/** GET /books/{id}/characters */
export interface CharacterSummary {
  id: string
  book_id: string
  name: string
  aliases: string[]
  role: string
  description: string
  appearance_chapter_ids: string[]
}

/** GET /characters/{id} */
export interface Character extends CharacterSummary {
  facts: CharacterFact[]
  relations: CharacterRelation[]
}

export interface CharacterPatch {
  name?: string
  aliases?: string[]
  role?: string
  description?: string
}

/** POST /characters/{id}/facts */
export interface CharacterFactInput {
  attribute: string
  value: string
  valid_from_chapter: number
  valid_to_chapter?: number
}

/** PATCH /facts/{id}：只提交作者改动过的字段 */
export interface CharacterFactPatch {
  value?: string
  valid_from_chapter?: number
  /** null 表示至今有效 */
  valid_to_chapter?: number | null
}

/** 世界观设定 */
export interface Setting {
  id: string
  book_id: string
  name: string
  type: string
  keys: string[]
  content: string
}

export interface SettingInput {
  name: string
  type: string
  keys: string[]
  content: string
}

/** PATCH /settings/{id} */
export type SettingPatch = Partial<SettingInput>

/** AI 整理出的设定草稿；只用于确认前预览，确认后才写入设定库 */
export interface SettingDraft {
  name: string
  type: string
  keys: string[]
  content: string
}

/** 伏笔状态：未回收 | 推进中 | 已回收 | 已遗忘（假设） */
export type ForeshadowStatus = 'open' | 'in_progress' | 'resolved' | 'forgotten'

/** 后端返回的关联线索（假设） */
export interface RelatedClue {
  chapter_id: string
  excerpt: string
  start_offset?: number
  end_offset?: number
}

export interface Foreshadowing {
  id: string
  book_id: string
  title: string
  status: ForeshadowStatus
  planted_chapter_id: string
  planted_excerpt: string
  planned_payoff: string
  related_clues: RelatedClue[]
  created_at: string
  updated_at: string
}

export interface ForeshadowingInput {
  title: string
  status?: ForeshadowStatus
  planted_chapter_id: string
  planted_excerpt?: string
  planned_payoff?: string
  related_clues?: RelatedClue[]
}

export type ForeshadowingPatch = Partial<ForeshadowingInput>

/** GET /books/{id}/timeline */
export interface TimelineEvent {
  id: string
  book_id: string
  chapter_id: string
  title: string
  description: string
  /** 故事内时间标签，如「雾月十六日 清晨」 */
  story_time: string
  /** 同一章节内的先后顺序 */
  order: number
  /** 关联的 timeline 类型 issue；后端未唯一命中时会省略该字段，适配层统一成 null */
  issue_id: string | null
  /** 后端用来匹配 issue 的证据句，本期只透传不展示 */
  evidence_quote?: string
  excerpt?: string
  start_offset?: number
  end_offset?: number
}

/** POST /books/{id}/query 的引用 */
export interface Citation {
  chapter_id: string
  start_offset: number
  end_offset: number
  excerpt: string
}

export interface QueryResponse {
  answer: string
  citations: Citation[]
}

/** 记忆分层：该层文本已按字符预算裁剪 */
export interface MemoryLayer {
  id: string
  label: string
  priority: number
  chars: number
  cap: number
  truncated: boolean
  /** 该层本次没有可注入内容（无数据或预算不足） */
  skipped: boolean
  text: string
}

export interface MemoryBudget {
  total_chars: number
  used_chars: number
  remaining_chars: number
  approx_tokens: number
  chars_per_token: number
}

/** GET /books/{book_id}/chapters/{chapter_id}/memory-context */
export interface MemoryContext {
  book_id: number
  chapter_id: number
  chapter_sort_order: number
  generated_at: string
  budget: MemoryBudget
  layers: MemoryLayer[]
  /** 按层拼接后的最终注入文本 */
  prompt: string
}

/** 资源账本里的一条变动（GET /books/{id}/resources、/characters/{id}/resources、快照 resources[].flows） */
export interface ResourceFlow {
  id: string
  chapter_id: string
  chapter_title: string
  chapter_sort_order: number
  /** 增减量：正数为获得，负数为消耗 */
  delta: number
  unit: string
  reason: string
  evidence_quote: string
  created_at: string
}

/** 某个持有者某种物品的余额与流水 */
export interface ResourceBalance {
  /** 持有者类型：人物或设定（地点/势力等） */
  holder_type: 'character' | 'setting'
  holder_id: string
  holder_name: string
  item: string
  unit: string
  balance: number
  /** 最近一次变动所在章节 */
  latest_chapter_id: string
  latest_chapter_title: string
  latest_chapter_sort_order: number
  latest_evidence: string
  flows: ResourceFlow[]
}

/** 快照里的事实：比人物详情多一段来源摘录 */
export interface SnapshotFact {
  id: string
  attribute: string
  value: string
  valid_from_chapter: number
  valid_to_chapter: number | null
  source_chapter_id: string
  source_excerpt: string
}

export interface SnapshotCharacter {
  id: string
  name: string
  aliases: string[]
  description: string
  /** 截至快照章节仍有效的事实 */
  facts: SnapshotFact[]
}

export interface SnapshotForeshadowing {
  id: string
  title: string
  description: string
  status: ForeshadowStatus
  planned_payoff: string
  planted_chapter_id: string
}

export interface SnapshotIssueStats {
  total: number
  by_type: Record<string, number>
  by_severity: Record<string, number>
}

/**
 * 章节状态：GET /chapters/{id}/snapshot 与 GET /books/{id}/state 共用同一形状。
 * source=snapshot 表示读的是分析时落库的快照，computed 表示按历史即时计算。
 */
export interface ChapterSnapshot {
  source: 'snapshot' | 'computed'
  book_id: string
  chapter_id: string
  chapter_sort_order: number
  generated_at: string
  characters: SnapshotCharacter[]
  relations: CharacterRelation[]
  resources: ResourceBalance[]
  /** 仅未回收（open / in_progress）的伏笔 */
  foreshadowings: SnapshotForeshadowing[]
  issues: SnapshotIssueStats
}

/** TXT 导入预览里的章节 */
export interface ImportChapter {
  index: number
  title: string
  char_count: number
  preview: string
}

/** POST /import/preview */
export interface ImportPreview {
  encoding: string
  /** 自动识别置信度低、按 GB18030 回退时为 true */
  encoding_fallback: boolean
  total_chars: number
  suggested_title: string
  chapters: ImportChapter[]
  warnings: string[]
}

/** POST /import */
export interface ImportResult {
  book_id: string
  chapters_created: number
  total_chars: number
  /** 目前恒为 fts_only：FTS 可用，向量索引待首次保存或重新分析补齐，不是失败 */
  index_status: string
  warnings: string[]
}

/** GET /books/{id}/analysis-candidates 的章节行 */
export interface AnalysisCandidateChapter {
  id: string
  title: string
  sort_order: number
  word_count: number
  /** 最近一次分析时间；null 表示从未分析 */
  analyzed_at: string | null
  /** 从未分析，或正文与最近一次分析时的指纹不一致 */
  content_changed: boolean
}

export interface AnalysisCandidates {
  total: number
  /** 需要分析的章节数（content_changed） */
  candidates: number
  chapters: AnalysisCandidateChapter[]
}

/** POST /books/{id}/analyze-batch 的 202 响应 */
export interface BatchAnalyzeJob {
  job_id: string
  total: number
  /** 已有分析结果、本次被跳过的章节数 */
  skipped: number
}

/** POST /import/jobs 的 202 响应：长篇小说分批导入任务 */
export interface ImportJobStart {
  job_id: string
  total: number
  encoding: string
  suggested_title: string
  warnings: string[]
}

/** GET /jobs/{id} 中导入任务的视图 */
export interface ImportJob {
  status: JobStatus
  progress: JobProgress
  message?: string
  result?: ImportResult | null
}

/** POST /jobs/{id}/cancel */
export interface CancelJobResult {
  status: string
}

/** POST /jobs/{id}/resume */
export interface ResumeJobResult {
  status: string
}

/** 章节体检状态：已分析 / 正文变了 / 还没分析 */
export type ChapterAnalysisStatus = 'analyzed' | 'stale' | 'unanalyzed'

/** 体检报告里的问题条目；章节级不带 chapter 信息，全书级带 */
export interface CheckupTopIssue {
  id: string
  type: string
  severity: IssueSeverity
  message: string
  excerpt: string
  start_offset: number
  end_offset: number
  status: IssueStatus
  chapter_id?: string
  chapter_title?: string
}

export interface CheckupChapterReport {
  chapter_id: string
  title: string
  sort_order: number
  word_count: number
  analysis_status: ChapterAnalysisStatus
  analyzed_at: string | null
  open_issues: number
  /** 固定包含高/中/低三个键，缺省为 0 */
  by_severity: Record<IssueSeverity, number>
  /** 稀疏对象：只包含出现过的类型 */
  by_type: Record<string, number>
  /** 章节摘要正文；分析成功前为 null */
  summary: string | null
  /** 摘要生成后正文又改过 */
  summary_stale: boolean
  /** 后端已按严重度 + 正文位置排好，前端不再排序 */
  top_issues: CheckupTopIssue[]
}

export interface CheckupSummary {
  total_chapters: number
  analyzed: number
  stale: number
  unanalyzed: number
  open_issues: number
  by_severity: Record<IssueSeverity, number>
  by_type: Record<string, number>
}

/** GET /books/{id}/checkup-report */
export interface CheckupReport {
  book_id: string
  generated_at: string
  summary: CheckupSummary
  chapters: CheckupChapterReport[]
  top_issues: CheckupTopIssue[]
}
