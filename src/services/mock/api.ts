/**
 * mock 实现：与真实后端同接口（MoJianApi），数据保存在内存里。
 * 分析任务会模拟 pending → running → done 的过程，并把 issue 重新锚定到当前正文。
 */
import { ChapterConflictError } from '../errors'
import type {
  AnalyzeJob,
  Book,
  Chapter,
  ChapterDigest,
  ChapterSnapshot,
  ChapterSummary,
  CheckupReport,
  CheckupTopIssue,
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
  ImportJob,
  ImportJobStart,
  ImportResult,
  Issue,
  IssueStatus,
  Job,
  MemoryContext,
  QueryResponse,
  RelatedClue,
  ResourceBalance,
  ResumeJobResult,
  SaveContentResult,
  Setting,
  SettingDraft,
  SettingInput,
  SettingPatch,
  TimelineEvent,
} from '../../types/api'
import type { MoJianApi } from '../api'
import { countWords, delay } from '../../utils/format'
import {
  BOOK_ID,
  SEED_CHAPTERS,
  SEED_CHARACTERS,
  SEED_FORESHADOWINGS,
  SEED_ISSUES,
  SEED_RELATIONS,
  SEED_SETTINGS,
  SEED_TIMELINE,
  type SeedIssue,
} from './data'

interface MockState {
  books: Book[]
  chapters: Record<string, Chapter>
  issues: Record<string, Issue[]>
  characters: Character[]
  settings: Setting[]
  foreshadowings: Foreshadowing[]
  timeline: TimelineEvent[]
}

interface MockJob {
  kind: 'single' | 'batch'
  chapterId?: string
  chapterIds?: string[]
  createdAt: number
  applied: boolean
  cancelRequested?: boolean
  appliedCount?: number
}

const JOB_PENDING_MS = 400
const JOB_TOTAL_MS = 2400

/** mock 模式下导入任务同步完成，保留任务视图供前端轮询 */
const importJobs = new Map<string, ImportJob>()

function emptyProgress(total = 0) {
  return {
    total,
    completed: 0,
    failed: 0,
    current_chapter_id: null,
    current_chapter_title: null,
    issues_found: 0,
  }
}

let idCounter = 0
function createId(prefix: string): string {
  idCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function findExcerpt(content: string, excerpt: string): { start_offset: number; end_offset: number } | undefined {
  const start = content.indexOf(excerpt)
  return start >= 0 ? { start_offset: start, end_offset: start + excerpt.length } : undefined
}

function withOffsets<T extends { chapter_id: string; excerpt: string; start_offset?: number; end_offset?: number }>(
  item: T,
  chapters: Record<string, Chapter>,
): T {
  if (item.start_offset !== undefined && item.end_offset !== undefined) return item
  const range = findExcerpt(chapters[item.chapter_id]?.content ?? '', item.excerpt)
  return range ? { ...item, ...range } : item
}

function anchorSeed(seed: SeedIssue, content: string, status: IssueStatus): Issue | null {
  const range = findExcerpt(content, seed.excerpt)
  if (!range) return null
  return {
    id: seed.id,
    chapter_id: seed.chapter_id,
    type: seed.type,
    severity: seed.severity,
    start_offset: range.start_offset,
    end_offset: range.end_offset,
    excerpt: seed.excerpt,
    message: seed.message,
    evidence: seed.evidence,
    status,
  }
}

const NGRAM_LENGTH = 6
const SOLID_TEXT = /^[\u4e00-\u9fa5A-Za-z0-9]+$/

/** 为没有预置 issue 的章节（如新建章节）推导重复表达提示，最多 3 条 */
function deriveRepetitionIssues(chapterId: string, content: string, previous: Map<string, Issue>): Issue[] {
  const occurrences = new Map<string, number[]>()
  for (let i = 0; i + NGRAM_LENGTH <= content.length; i += 1) {
    const gram = content.slice(i, i + NGRAM_LENGTH)
    if (!SOLID_TEXT.test(gram)) continue
    const positions = occurrences.get(gram)
    if (positions) positions.push(i)
    else occurrences.set(gram, [i])
  }

  const candidates = [...occurrences.entries()]
    .filter(([, positions]) => positions.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || a[1][0] - b[1][0])

  const chosen: { gram: string; positions: number[] }[] = []
  for (const [gram, positions] of candidates) {
    if (chosen.length >= 3) break
    const overlaps = chosen.some(
      (item) =>
        item.gram.includes(gram) ||
        gram.includes(item.gram) ||
        item.positions.some((p) => positions.some((q) => Math.abs(p - q) < NGRAM_LENGTH)),
    )
    if (overlaps) continue
    chosen.push({ gram, positions })
  }

  return chosen.map(({ gram, positions }) => {
    const id = `derived-${chapterId}-${gram}`
    const start = positions[0]
    return {
      id,
      chapter_id: chapterId,
      type: 'repetition',
      severity: 'low',
      start_offset: start,
      end_offset: start + gram.length,
      excerpt: gram,
      message: `「${gram}」在本章出现了 ${positions.length} 次，建议变换表达。`,
      evidence: [],
      status: previous.get(id)?.status ?? 'open',
    }
  })
}

const STOP_CHARS = new Set(
  '的了是在我你他她它吗呢么吧和与或就都也还又很更最被把让给对从到为以之其这那有没不要会能可想说知道什么怎么哪为什么如果因为所以但而却只才刚正曾将要已'.split(''),
)

/** 问答检索用词：拉丁词整体保留，中文切成二元组并过滤虚词 */
function extractTerms(question: string): string[] {
  const terms = new Set<string>()
  for (const word of question.match(/[A-Za-z0-9]{2,}/g) ?? []) terms.add(word.toLowerCase())
  for (const run of question.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    if (run.length <= 2) {
      terms.add(run)
      continue
    }
    for (let i = 0; i + 2 <= run.length; i += 1) {
      const gram = run.slice(i, i + 2)
      if (![...gram].some((char) => STOP_CHARS.has(char))) terms.add(gram)
    }
  }
  return [...terms]
}

function splitSentences(content: string): { start: number; end: number; text: string }[] {
  const sentences: { start: number; end: number; text: string }[] = []
  const pattern = /[^。！？!?\n]+[。！？!?]?/g
  let match = pattern.exec(content)
  while (match) {
    const text = match[0].trim()
    if (text) {
      const lead = match[0].indexOf(text)
      sentences.push({ start: match.index + lead, end: match.index + lead + text.length, text })
    }
    match = pattern.exec(content)
  }
  return sentences
}

function createInitialState(): MockState {
  const now = new Date().toISOString()
  const chapters: Record<string, Chapter> = {}
  for (const seed of SEED_CHAPTERS) {
    chapters[seed.id] = {
      id: seed.id,
      book_id: BOOK_ID,
      title: seed.title,
      sort_order: seed.sort_order,
      content: seed.content,
      word_count: countWords(seed.content),
      updated_at: now,
    }
  }

  const issues: Record<string, Issue[]> = {}
  for (const seed of SEED_ISSUES) {
    const issue = anchorSeed(seed, chapters[seed.chapter_id]?.content ?? '', 'open')
    if (!issue) continue
    issues[seed.chapter_id] = [...(issues[seed.chapter_id] ?? []), issue]
  }

  const characters: Character[] = SEED_CHARACTERS.map((seed) => ({
    id: seed.id,
    book_id: BOOK_ID,
    name: seed.name,
    aliases: seed.aliases,
    role: seed.role,
    description: seed.description,
    appearance_chapter_ids: seed.appearance_chapter_ids,
    facts: seed.facts.map((fact) => ({ ...fact, character_id: seed.id })),
    relations: SEED_RELATIONS.filter(
      (relation) => relation.from_character_id === seed.id || relation.to_character_id === seed.id,
    ),
  }))

  const foreshadowings: Foreshadowing[] = SEED_FORESHADOWINGS.map((seed) => ({
    id: seed.id,
    book_id: BOOK_ID,
    title: seed.title,
    status: seed.status,
    planted_chapter_id: seed.planted_chapter_id,
    planted_excerpt: seed.planted_excerpt,
    planned_payoff: seed.planned_payoff,
    related_clues: seed.related_clues.map((clue) => withOffsets(clue, chapters)),
    created_at: now,
    updated_at: now,
  }))

  const timeline: TimelineEvent[] = SEED_TIMELINE.map((seed) => {
    const located: RelatedClue = withOffsets({ chapter_id: seed.chapter_id, excerpt: seed.excerpt ?? '' }, chapters)
    return {
      id: seed.id,
      book_id: BOOK_ID,
      chapter_id: seed.chapter_id,
      title: seed.title,
      description: seed.description,
      story_time: seed.story_time,
      order: seed.order,
      issue_id: seed.issue_id,
      excerpt: seed.excerpt,
      start_offset: located.start_offset,
      end_offset: located.end_offset,
    }
  })

  const settings: Setting[] = SEED_SETTINGS.map((seed) => ({ ...seed, book_id: BOOK_ID }))

  return {
    books: [{ id: BOOK_ID, title: '雾港来信', created_at: now, updated_at: now }],
    chapters,
    issues,
    characters,
    settings,
    foreshadowings,
    timeline,
  }
}

const state = createInitialState()
const jobs = new Map<string, MockJob>()
/** 已分析章节的“分析时间”，批量完成后补写；导入的新章节默认未分析 */
const analyzedAt = new Map<string, string>()
for (const chapterId of Object.keys(state.issues)) {
  const chapter = state.chapters[chapterId]
  if (chapter) analyzedAt.set(chapterId, chapter.updated_at)
}

function requireChapter(chapterId: string): Chapter {
  const chapter = state.chapters[chapterId]
  if (!chapter) throw new Error(`章节不存在：${chapterId}`)
  return chapter
}

function toSummary(chapter: Chapter): ChapterSummary {
  const { content: _content, ...summary } = chapter
  return summary
}

function sortedChapters(bookId: string): Chapter[] {
  return Object.values(state.chapters)
    .filter((chapter) => chapter.book_id === bookId)
    .sort((a, b) => a.sort_order - b.sort_order)
}

/** 演示用流水：首位人物的银元为负余额，第一个设定持有通行许可 */
interface DemoResourceSeed {
  holder_type: 'character' | 'setting'
  holder_id: string
  holder_name: string
  item: string
  unit: string
  chapter_id: string
  delta: number
  reason: string
  evidence_quote: string
}

function demoResourceSeeds(bookId: string): DemoResourceSeed[] {
  const character = state.characters.find((item) => item.book_id === bookId)
  const setting = state.settings.find((item) => item.book_id === bookId)
  const [first, second] = sortedChapters(bookId)
  const seeds: DemoResourceSeed[] = []
  if (character && first) {
    seeds.push(
      {
        holder_type: 'character',
        holder_id: character.id,
        holder_name: character.name,
        item: '银元',
        unit: '枚',
        chapter_id: first.id,
        delta: -5,
        reason: '向老周买下旧船票',
        evidence_quote: '钥匙磨得发亮，齿痕却比寻常的深。',
      },
      {
        holder_type: 'character',
        holder_id: character.id,
        holder_name: character.name,
        item: '银元',
        unit: '枚',
        chapter_id: (second ?? first).id,
        delta: 2,
        reason: '替人修好旧录音笔',
        evidence_quote: '录音里只有潮声，和一段很长的沉默。',
      },
    )
  }
  if (setting && first) {
    seeds.push({
      holder_type: 'setting',
      holder_id: setting.id,
      holder_name: setting.name,
      item: '通行许可',
      unit: '份',
      chapter_id: first.id,
      delta: 1,
      reason: '港务局发放给码头的通行许可',
      evidence_quote: '',
    })
  }
  return seeds
}

function aggregateResources(
  bookId: string,
  asOfChapter: number | undefined,
  holder?: { type: 'character' | 'setting'; id: string },
): ResourceBalance[] {
  const limit = asOfChapter ?? sortedChapters(bookId).length
  const groups = new Map<string, ResourceBalance>()
  for (const seed of demoResourceSeeds(bookId)) {
    const chapter = state.chapters[seed.chapter_id]
    if (!chapter || chapter.sort_order > limit) continue
    if (holder && (seed.holder_type !== holder.type || seed.holder_id !== holder.id)) continue

    const key = `${seed.holder_type}|${seed.holder_id}|${seed.item}`
    const group = groups.get(key) ?? {
      holder_type: seed.holder_type,
      holder_id: seed.holder_id,
      holder_name: seed.holder_name,
      item: seed.item,
      unit: seed.unit,
      balance: 0,
      latest_chapter_id: '',
      latest_chapter_title: '',
      latest_chapter_sort_order: 0,
      latest_evidence: '',
      flows: [],
    }
    group.balance = Math.round((group.balance + seed.delta) * 1e6) / 1e6
    if (seed.unit) group.unit = seed.unit
    group.latest_chapter_id = seed.chapter_id
    group.latest_chapter_title = chapter.title
    group.latest_chapter_sort_order = chapter.sort_order
    group.latest_evidence = seed.evidence_quote
    group.flows.push({
      id: `${key}-${group.flows.length + 1}`,
      chapter_id: seed.chapter_id,
      chapter_title: chapter.title,
      chapter_sort_order: chapter.sort_order,
      delta: seed.delta,
      unit: seed.unit,
      reason: seed.reason,
      evidence_quote: seed.evidence_quote,
      created_at: '',
    })
    groups.set(key, group)
  }
  return [...groups.values()].sort(
    (a, b) => a.holder_name.localeCompare(b.holder_name, 'zh') || a.item.localeCompare(b.item, 'zh'),
  )
}

const SEVERITY_TO_BACKEND: Record<Issue['severity'], string> = { high: 'error', medium: 'warning', low: 'info' }

/** 按章节即时计算一份状态；source=snapshot 用于模拟“分析后的快照” */
function buildMockSnapshot(bookId: string, chapter: Chapter, source: ChapterSnapshot['source']): ChapterSnapshot {
  const characters = state.characters
    .filter((item) => item.book_id === bookId)
    .map((character) => ({
      id: character.id,
      name: character.name,
      aliases: character.aliases,
      description: character.description,
      facts: character.facts
        .filter(
          (fact) =>
            fact.valid_from_chapter <= chapter.sort_order &&
            (fact.valid_to_chapter === null || fact.valid_to_chapter >= chapter.sort_order),
        )
        .map((fact) => ({
          id: fact.id,
          attribute: fact.attribute,
          value: fact.value,
          valid_from_chapter: fact.valid_from_chapter,
          valid_to_chapter: fact.valid_to_chapter,
          source_chapter_id: fact.source_chapter_id,
          source_excerpt: '',
        })),
    }))

  const issues = state.issues[chapter.id] ?? []
  const by_type: Record<string, number> = {}
  const by_severity: Record<string, number> = {}
  for (const issue of issues) {
    by_type[issue.type] = (by_type[issue.type] ?? 0) + 1
    const severity = SEVERITY_TO_BACKEND[issue.severity]
    by_severity[severity] = (by_severity[severity] ?? 0) + 1
  }

  return {
    source,
    book_id: bookId,
    chapter_id: chapter.id,
    chapter_sort_order: chapter.sort_order,
    generated_at: new Date().toISOString(),
    characters,
    relations: clone(SEED_RELATIONS.filter((item) => item.book_id === bookId)),
    // 快照里的账本是分析时点的旧数据，界面用实时接口，这里保持空数组以贴近真实后端
    resources: [],
    foreshadowings: state.foreshadowings
      .filter((item) => item.book_id === bookId && (item.status === 'open' || item.status === 'in_progress'))
      .map((item) => ({
        id: item.id,
        title: item.title,
        description: '',
        status: item.status,
        planned_payoff: item.planned_payoff,
        planted_chapter_id: item.planted_chapter_id,
      })),
    issues: { total: issues.length, by_type, by_severity },
  }
}

/** 分析完成时把 issue 重新锚定到当前正文，并保留用户已经处理过的状态 */
function applyAnalysis(chapterId: string): void {
  const chapter = state.chapters[chapterId]
  if (!chapter) return
  const previous = new Map((state.issues[chapterId] ?? []).map((issue) => [issue.id, issue]))
  const seeds = SEED_ISSUES.filter((seed) => seed.chapter_id === chapterId)

  const next: Issue[] = []
  for (const seed of seeds) {
    const issue = anchorSeed(seed, chapter.content, previous.get(seed.id)?.status ?? 'open')
    if (issue) next.push(issue)
  }
  if (seeds.length === 0) next.push(...deriveRepetitionIssues(chapterId, chapter.content, previous))

  state.issues[chapterId] = next
}

/** 章节标题行：第X章 / 第X节 / 第X回，可带副标题 */
const IMPORT_HEADING = /^\s*第[〇零一二三四五六七八九十百千万亿两0-9]+[章节回](?:[\s:：.·、-]+[^\n]{0,40})?\s*$/

function suggestedTitleFromName(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim() || '未命名书稿'
}

async function decodeImportFile(
  file: File,
  encoding?: string,
): Promise<{ text: string; encoding: string; fallback: boolean; warnings: string[] }> {
  const buffer = await file.arrayBuffer()
  const decode = (label: string) => new TextDecoder(label, { fatal: true }).decode(buffer)
  if (encoding) {
    try {
      return { text: decode(encoding), encoding, fallback: false, warnings: [] }
    } catch {
      throw new Error(`文件无法按 ${encoding} 解码，请换一种编码`)
    }
  }
  try {
    return { text: decode('utf-8'), encoding: 'utf-8', fallback: false, warnings: [] }
  } catch {
    try {
      return {
        text: decode('gb18030'),
        encoding: 'gb18030',
        fallback: true,
        warnings: ['编码识别置信度偏低，已按 GB18030 回退'],
      }
    } catch {
      throw new Error('无法识别文件编码，请另存为 UTF-8 或 GB18030 后重试')
    }
  }
}

/** 把文本拆成章节；auto 找不到标题行时整篇算一章 */
function splitImportText(
  text: string,
  mode: 'auto' | 'single',
): { title: string; content: string }[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (mode === 'single') {
    return [{ title: '全文', content: text.trim() }]
  }

  const chapters: { title: string; content: string }[] = []
  let current: { title: string; content: string[] } | null = null
  for (const line of lines) {
    if (IMPORT_HEADING.test(line)) {
      if (current) chapters.push({ title: current.title, content: current.content.join('\n').trim() })
      current = { title: line.trim(), content: [] }
    } else if (current) {
      current.content.push(line)
    }
  }
  if (current) chapters.push({ title: current.title, content: current.content.join('\n').trim() })

  if (chapters.length === 0) return [{ title: '全文', content: text.trim() }]
  return chapters
}

/** 批量模拟：每章约 1.4 秒，取消只在章节之间生效 */
const BATCH_CHAPTER_MS = 1400

function batchJobView(job: MockJob): Job {
  const chapterIds = job.chapterIds ?? []
  const total = chapterIds.length
  const elapsed = Date.now() - job.createdAt
  const completed = Math.min(total, Math.max(0, Math.floor(elapsed / BATCH_CHAPTER_MS)))
  const finished = completed >= total
  const canceled = Boolean(job.cancelRequested) && !finished

  // 已完成的章节落地分析结果，每章只应用一次
  const appliedCount = job.appliedCount ?? 0
  for (let index = appliedCount; index < completed; index += 1) {
    const chapterId = chapterIds[index]
    if (chapterId && state.chapters[chapterId]) {
      applyAnalysis(chapterId)
      analyzedAt.set(chapterId, new Date().toISOString())
    }
  }
  job.appliedCount = Math.max(appliedCount, completed)

  const issuesFound = chapterIds
    .slice(0, completed)
    .reduce((sum, chapterId) => sum + (state.issues[chapterId]?.length ?? 0), 0)
  const currentChapter = completed < total ? state.chapters[chapterIds[completed]] : undefined
  const progress = {
    total,
    completed,
    failed: 0,
    current_chapter_id: currentChapter?.id ?? null,
    current_chapter_title: currentChapter?.title ?? null,
    issues_found: issuesFound,
  }
  const result = {
    total,
    completed,
    failed: 0,
    issues_found: issuesFound,
    failures: [],
    elapsed_seconds: Math.round(elapsed / 100) / 10,
  }

  if (finished) return { status: 'done', progress, result }
  if (canceled) return { status: 'canceled', progress, message: '已取消，已完成部分保留', result }
  const pending = completed === 0 && elapsed < JOB_PENDING_MS
  return { status: pending ? 'pending' : 'running', progress, message: '正在逐章分析' }
}

/** 与后端一致的排序：严重度 error>warning>info，再按正文位置 */
const CHECKUP_SEVERITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 }

function mockCheckupIssue(issue: Issue, chapter?: Chapter): CheckupTopIssue {
  return {
    id: issue.id,
    type: issue.type,
    severity: issue.severity,
    message: issue.message ?? '',
    excerpt: issue.excerpt ?? '',
    start_offset: issue.start_offset,
    end_offset: issue.end_offset,
    status: issue.status,
    chapter_id: chapter?.id,
    chapter_title: chapter?.title,
  }
}

function buildCheckupReport(bookId: string): CheckupReport {
  const chapters = sortedChapters(bookId)

  const sortedOpenIssues = (chapter: Chapter): Issue[] =>
    (state.issues[chapter.id] ?? [])
      .filter((issue) => issue.status === 'open')
      .sort(
        (a, b) =>
          (CHECKUP_SEVERITY_ORDER[a.severity] ?? 9) - (CHECKUP_SEVERITY_ORDER[b.severity] ?? 9) ||
          a.start_offset - b.start_offset,
      )

  const chapterReports = chapters.map((chapter) => {
    const open = sortedOpenIssues(chapter)
    const bySeverity: Record<'high' | 'medium' | 'low', number> = { high: 0, medium: 0, low: 0 }
    const byType: Record<string, number> = {}
    for (const issue of open) {
      bySeverity[issue.severity] += 1
      byType[issue.type] = (byType[issue.type] ?? 0) + 1
    }
    return {
      chapter_id: chapter.id,
      title: chapter.title,
      sort_order: chapter.sort_order,
      word_count: chapter.word_count,
      analysis_status: (analyzedAt.has(chapter.id) ? 'analyzed' : 'unanalyzed') as 'analyzed' | 'unanalyzed',
      analyzed_at: analyzedAt.get(chapter.id) ?? null,
      open_issues: open.length,
      by_severity: bySeverity,
      by_type: byType,
      summary: analyzedAt.has(chapter.id)
        ? `${chapter.title}：本章围绕已有线索展开，共记录 ${open.length} 条待处理问题。`
        : null,
      summary_stale: false,
      // 章节级条目不带 chapter 信息
      top_issues: open.slice(0, 3).map((issue) => mockCheckupIssue(issue)),
    }
  })

  const bookTopIssues = chapters
    .flatMap((chapter) => sortedOpenIssues(chapter).map((issue) => mockCheckupIssue(issue, chapter)))
    .sort(
      (a, b) =>
        (CHECKUP_SEVERITY_ORDER[a.severity] ?? 9) - (CHECKUP_SEVERITY_ORDER[b.severity] ?? 9) ||
        a.start_offset - b.start_offset,
    )
    .slice(0, 10)

  const bySeverity: Record<'high' | 'medium' | 'low', number> = { high: 0, medium: 0, low: 0 }
  const byType: Record<string, number> = {}
  for (const chapter of chapterReports) {
    bySeverity.high += chapter.by_severity.high
    bySeverity.medium += chapter.by_severity.medium
    bySeverity.low += chapter.by_severity.low
    for (const [type, count] of Object.entries(chapter.by_type)) {
      byType[type] = (byType[type] ?? 0) + count
    }
  }

  return {
    book_id: bookId,
    generated_at: new Date().toISOString(),
    summary: {
      total_chapters: chapters.length,
      analyzed: chapterReports.filter((chapter) => chapter.analysis_status === 'analyzed').length,
      stale: 0,
      unanalyzed: chapterReports.filter((chapter) => chapter.analysis_status === 'unanalyzed').length,
      open_issues: chapterReports.reduce((sum, chapter) => sum + chapter.open_issues, 0),
      by_severity: bySeverity,
      by_type: byType,
    },
    chapters: chapterReports,
    top_issues: bookTopIssues,
  }
}

async function importBookImpl(
  file: File,
  input: { title?: string; split: 'auto' | 'single'; encoding?: string },
): Promise<ImportResult> {
  await delay(240)
  const decoded = await decodeImportFile(file, input.encoding)
  const baseTitle = input.title?.trim() || suggestedTitleFromName(file.name)
  const uniqueTitle = state.books.some((book) => book.title === baseTitle) ? `${baseTitle}（导入）` : baseTitle
  const now = new Date().toISOString()
  const book: Book = { id: createId('book'), title: uniqueTitle, created_at: now, updated_at: now }
  state.books.push(book)

  const chapters = splitImportText(decoded.text, input.split)
  chapters.forEach((chapter, index) => {
    const id = createId('ch')
    state.chapters[id] = {
      id,
      book_id: book.id,
      title: chapter.title.slice(0, 120),
      sort_order: index + 1,
      content: chapter.content,
      word_count: countWords(chapter.content),
      updated_at: now,
    }
    state.issues[id] = []
  })

  return {
    book_id: book.id,
    chapters_created: chapters.length,
    total_chars: decoded.text.length,
    index_status: 'fts_only',
    warnings: [
      ...decoded.warnings,
      '向量索引待首次保存或重新分析补齐（index_status=fts_only）',
    ],
  }
}

const SETTING_TYPE_HINTS: { type: string; pattern: RegExp }[] = [
  { type: 'faction', pattern: /势力|组织|门派|家族|帮派|军队|朝廷|王国|公会|商会/ },
  { type: 'location', pattern: /地点|城市|城镇|港口|村庄|山川|岛|楼|塔|殿|街|巷|湖|河|海|域/ },
  { type: 'item', pattern: /道具|物品|武器|法宝|剑|刀|枪|药|符|丹|钥匙|信物/ },
  { type: 'system', pattern: /体系|规则|等级|制度|货币|修炼|法术|魔法|功法|历法/ },
]

function inferSettingType(text: string): string {
  return SETTING_TYPE_HINTS.find((hint) => hint.pattern.test(text))?.type ?? 'other'
}

function parseSettingTypeLabel(label: string): string {
  if (!label) return ''
  if (/势力|组织|门派|家族|帮派|军队|朝廷|王国|公会|商会/.test(label)) return 'faction'
  if (/地点|城市|城镇|港口|村庄|山川|岛|楼|塔|殿|街|巷|湖|河|海|域/.test(label)) return 'location'
  if (/道具|物品|武器|法宝|剑|刀|枪|药|符|丹|钥匙|信物/.test(label)) return 'item'
  if (/体系|规则|等级|制度|货币|修炼|法术|魔法|功法|历法/.test(label)) return 'system'
  return 'other'
}

function cleanDraftLine(line: string): string {
  return line
    .trim()
    .replace(/^[-*•·]\s*/, '')
    .replace(/^\d+[.、)]\s*/, '')
    .trim()
}

function isDraftHeading(line: string): boolean {
  const cleaned = cleanDraftLine(line)
  return /^(?:#{1,6}\s+|【.+?】|(势力|地点|道具|物品|体系|规则|人物|时间线|其他)[：:])/.test(cleaned)
}

/** 空行或新的分类标题都视为条目边界，兼容作者不空行直接往下写 */
function splitDraftBlocks(text: string): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: string[] = []
  let current: string[] = []

  const flush = () => {
    const block = current.join('\n').trim()
    if (block) blocks.push(block)
    current = []
  }

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) {
      flush()
      continue
    }
    if (isDraftHeading(line) && current.length > 0) flush()
    current.push(line)
  }
  flush()
  return blocks
}

/** mock 的「AI 整理」：按空行/分类标题分块、识别前缀，生成可确认的设定草稿 */
function organizeSettingText(text: string): SettingDraft[] {
  const blocks = splitDraftBlocks(text)

  const items: SettingDraft[] = []
  const seen = new Set<string>()

  for (const block of blocks) {
    const lines = block.split('\n').map(cleanDraftLine).filter(Boolean)
    if (lines.length === 0) continue

    let name = ''
    let type = ''
    let contentLines = lines.slice(1)
    const first = lines[0]
    const prefixed = first.match(
      /^(?:#{1,6}\s*)?(?:【(.+?)】|(势力|地点|道具|物品|体系|规则|人物|时间线|其他)[：:]\s*)(.*)$/,
    )

    if (prefixed) {
      type = parseSettingTypeLabel(prefixed[1] ?? prefixed[2] ?? '')
      const rest = (prefixed[3] ?? '').trim()
      const cut = rest.search(/[\s，,。；;]/)
      if (cut > 0) {
        name = rest.slice(0, cut).trim()
        contentLines = [rest.slice(cut + 1).trim(), ...lines.slice(1)]
      } else {
        name = rest
      }
    } else if (/^#{1,6}\s+/.test(first)) {
      name = first.replace(/^#{1,6}\s+/, '').trim()
    } else {
      const inline = first.match(/^([^：:]{1,20})[：:]\s*(.+)$/)
      if (inline && inline[2]) {
        name = inline[1].trim()
        contentLines = [inline[2].trim(), ...lines.slice(1)]
      } else {
        name = first
      }
    }

    name = name.replace(/[：:]\s*$/, '').trim()
    if (!name) continue
    if (name.length > 20) name = name.slice(0, 20)

    let content = contentLines.filter(Boolean).join('\n').trim()
    if (!content) content = block
    if (!type) type = inferSettingType(`${name}\n${content}`)

    const dedupe = name.replace(/\s+/g, '')
    if (seen.has(dedupe)) continue
    seen.add(dedupe)
    items.push({ name, type, keys: [name], content })
    if (items.length >= 20) break
  }

  return items
}

export const mockApi: MoJianApi = {
  async listBooks() {
    await delay(120)
    return clone(state.books)
  },

  async createBook(input: CreateBookInput) {
    await delay(120)
    const now = new Date().toISOString()
    const book: Book = { id: createId('book'), title: input.title, created_at: now, updated_at: now }
    state.books.push(book)
    return clone(book)
  },

  async listChapters(bookId: string) {
    await delay(120)
    return clone(sortedChapters(bookId).map(toSummary))
  },

  async createChapter(bookId: string, input: CreateChapterInput) {
    await delay(150)
    const now = new Date().toISOString()
    const chapter: Chapter = {
      id: createId('ch'),
      book_id: bookId,
      title: input.title,
      sort_order: input.sort_order,
      content: '',
      word_count: 0,
      updated_at: now,
    }
    state.chapters[chapter.id] = chapter
    state.issues[chapter.id] = []
    return clone(toSummary(chapter))
  },

  async getChapter(chapterId: string) {
    await delay(120)
    return clone(requireChapter(chapterId))
  },

  async getChapterSummary(chapterId: string): Promise<ChapterDigest | null> {
    await delay(120)
    const chapter = requireChapter(chapterId)
    const analyzed = analyzedAt.get(chapterId)
    if (!analyzed) return null
    const issues = (state.issues[chapterId] ?? []).filter((issue) => issue.status === 'open')
    return {
      chapter_id: chapter.id,
      book_id: chapter.book_id,
      summary: `${chapter.title}：本章围绕已有线索展开，共记录 ${issues.length} 条待处理问题。`,
      key_events: issues
        .slice(0, 3)
        .map((issue) => issue.message || issue.excerpt)
        .filter(Boolean),
      characters: [],
      open_threads: issues
        .slice(3, 6)
        .map((issue) => issue.message)
        .filter(Boolean),
      generated_at: analyzed,
      stale: false,
    }
  },

  async saveChapterContent(
    chapterId: string,
    content: string,
    baseUpdatedAt?: string | null,
  ): Promise<SaveContentResult> {
    await delay(260)
    const chapter = requireChapter(chapterId)
    // 模拟乐观锁：传了 base 且与当前版本不一致即冲突
    if (baseUpdatedAt && chapter.updated_at && baseUpdatedAt !== chapter.updated_at) {
      throw new ChapterConflictError('章节已被其他窗口修改', chapter.updated_at)
    }
    const savedAt = new Date().toISOString()
    chapter.content = content
    chapter.word_count = countWords(content)
    chapter.updated_at = savedAt
    return { word_count: chapter.word_count, saved_at: savedAt, updated_at: savedAt, reindex_status: 'ok' }
  },

  async analyzeChapter(chapterId: string): Promise<AnalyzeJob> {
    await delay(150)
    requireChapter(chapterId)
    const jobId = createId('job')
    jobs.set(jobId, { kind: 'single', chapterId, createdAt: Date.now(), applied: false })
    return { job_id: jobId }
  },

  async getJob(jobId: string): Promise<Job> {
    await delay(80)
    const job = jobs.get(jobId)
    if (!job) throw new Error(`任务不存在：${jobId}`)
    if (job.kind === 'batch') return batchJobView(job)
    const chapter = job.chapterId ? state.chapters[job.chapterId] : undefined
    const progress = (completed: number) => ({
      total: 1,
      completed,
      failed: 0,
      current_chapter_id: job.chapterId ?? null,
      current_chapter_title: chapter?.title ?? null,
      issues_found: 0,
    })
    const elapsed = Date.now() - job.createdAt
    if (elapsed < JOB_PENDING_MS) return { status: 'pending', progress: progress(0) }
    if (elapsed < JOB_TOTAL_MS) {
      return { status: 'running', progress: progress(0), message: '正在比对人物事实与时间线' }
    }
    if (!job.applied && job.chapterId) {
      applyAnalysis(job.chapterId)
      analyzedAt.set(job.chapterId, new Date().toISOString())
      job.applied = true
    }
    return { status: 'done', progress: progress(1) }
  },

  async getAnalysisCandidates(bookId: string) {
    await delay(140)
    const chapters = sortedChapters(bookId).map((chapter) => {
      const analyzed = analyzedAt.get(chapter.id) ?? null
      return {
        id: chapter.id,
        title: chapter.title,
        sort_order: chapter.sort_order,
        word_count: chapter.word_count,
        analyzed_at: analyzed,
        content_changed: analyzed === null,
      }
    })
    return {
      total: chapters.length,
      candidates: chapters.filter((chapter) => chapter.content_changed).length,
      chapters,
    }
  },

  async startBatchAnalysis(bookId: string, input: { chapter_ids?: string[]; include_analyzed?: boolean }) {
    await delay(160)
    const rows = sortedChapters(bookId)
    const selected = (input.chapter_ids ?? rows.map((chapter) => chapter.id)).filter((chapterId) =>
      Boolean(state.chapters[chapterId]),
    )
    const eligible = selected.filter(
      (chapterId) => input.include_analyzed || !analyzedAt.has(chapterId),
    )
    if (eligible.length === 0) throw new Error('没有需要分析的章节')
    const jobId = createId('job')
    jobs.set(jobId, {
      kind: 'batch',
      chapterIds: eligible,
      createdAt: Date.now(),
      applied: false,
      appliedCount: 0,
    })
    return { job_id: jobId, total: eligible.length, skipped: selected.length - eligible.length }
  },

  async cancelJob(jobId: string) {
    await delay(120)
    const job = jobs.get(jobId)
    if (!job) throw new Error('任务不存在')
    if (job.kind !== 'batch') throw new Error('该任务不支持取消')
    const view = batchJobView(job)
    if (view.status === 'done' || view.status === 'canceled') {
      throw new Error(`任务已结束（状态：${view.status}），无法取消`)
    }
    job.cancelRequested = true
    return { status: 'canceling' }
  },

  async getCheckupReport(bookId: string) {
    await delay(160)
    if (!state.books.some((book) => book.id === bookId)) throw new Error('书籍不存在')
    return buildCheckupReport(bookId)
  },

  async listIssues(chapterId: string) {
    await delay(120)
    return clone(state.issues[chapterId] ?? [])
  },

  async updateIssueStatus(issueId: string, status: IssueStatus) {
    await delay(120)
    for (const issues of Object.values(state.issues)) {
      const issue = issues.find((item) => item.id === issueId)
      if (issue) {
        issue.status = status
        return clone(issue)
      }
    }
    throw new Error(`问题不存在：${issueId}`)
  },

  async listCharacters(bookId: string): Promise<CharacterSummary[]> {
    await delay(140)
    return clone(
      state.characters
        .filter((character) => character.book_id === bookId)
        .map(({ facts: _facts, relations: _relations, ...summary }) => summary),
    )
  },

  async getCharacter(characterId: string) {
    await delay(140)
    const character = state.characters.find((item) => item.id === characterId)
    if (!character) throw new Error(`人物不存在：${characterId}`)
    return clone(character)
  },

  async listRelations(bookId: string): Promise<CharacterRelation[]> {
    await delay(120)
    return clone(SEED_RELATIONS.filter((relation) => relation.book_id === bookId))
  },

  async getCharacterFacts(characterId: string, asOfChapter: number) {    await delay(140)
    const character = state.characters.find((item) => item.id === characterId)
    if (!character) throw new Error(`人物不存在：${characterId}`)
    return clone(
      character.facts.filter(
        (fact) =>
          fact.valid_from_chapter <= asOfChapter &&
          (fact.valid_to_chapter === null || fact.valid_to_chapter >= asOfChapter),
      ),
    )
  },

  async updateCharacter(characterId: string, patch: CharacterPatch) {
    await delay(140)
    const character = state.characters.find((item) => item.id === characterId)
    if (!character) throw new Error(`人物不存在：${characterId}`)
    Object.assign(character, patch)
    return clone(character)
  },

  async addCharacterFact(characterId: string, input: CharacterFactInput) {
    await delay(140)
    const character = state.characters.find((item) => item.id === characterId)
    if (!character) throw new Error(`人物不存在：${characterId}`)
    const fact: CharacterFact = {
      id: createId('fact'),
      character_id: characterId,
      attribute: input.attribute,
      value: input.value,
      valid_from_chapter: input.valid_from_chapter,
      valid_to_chapter: input.valid_to_chapter ?? null,
      source_chapter_id: sortedChapters(character.book_id)[input.valid_from_chapter - 1]?.id ?? '',
    }
    character.facts.push(fact)
    return clone(fact)
  },

  async updateCharacterFact(factId: string, patch: CharacterFactPatch) {
    await delay(140)
    for (const character of state.characters) {
      const fact = character.facts.find((item) => item.id === factId)
      if (!fact) continue
      // 与后端一致：value 不能为空，失效章节不能早于生效章节
      if (patch.value !== undefined && !patch.value.trim()) throw new Error('事实内容不能为空')
      const from = patch.valid_from_chapter ?? fact.valid_from_chapter
      const to = patch.valid_to_chapter === undefined ? fact.valid_to_chapter : patch.valid_to_chapter
      if (to !== null && to < from) throw new Error('失效章节不能早于生效章节')
      if (patch.value !== undefined) fact.value = patch.value
      if (patch.valid_from_chapter !== undefined) fact.valid_from_chapter = patch.valid_from_chapter
      if (patch.valid_to_chapter !== undefined) fact.valid_to_chapter = patch.valid_to_chapter
      return clone(fact)
    }
    throw new Error(`事实不存在：${factId}`)
  },

  async deleteCharacterFact(factId: string) {
    await delay(140)
    for (const character of state.characters) {
      const index = character.facts.findIndex((item) => item.id === factId)
      if (index < 0) continue
      character.facts.splice(index, 1)
      return
    }
    throw new Error(`事实不存在：${factId}`)
  },

  async listSettings(bookId: string) {
    await delay(140)
    return clone(state.settings.filter((setting) => setting.book_id === bookId))
  },

  async createSetting(bookId: string, input: SettingInput) {
    await delay(140)
    if (!input.name.trim()) throw new Error('设定名称不能为空')
    const setting: Setting = { id: createId('setting'), book_id: bookId, ...input }
    state.settings.push(setting)
    return clone(setting)
  },

  async updateSetting(settingId: string, patch: SettingPatch) {
    await delay(140)
    const setting = state.settings.find((item) => item.id === settingId)
    if (!setting) throw new Error(`设定不存在：${settingId}`)
    if (patch.name !== undefined && !patch.name.trim()) throw new Error('设定名称不能为空')
    Object.assign(setting, patch)
    return clone(setting)
  },

  async deleteSetting(settingId: string) {
    await delay(140)
    const index = state.settings.findIndex((item) => item.id === settingId)
    if (index < 0) throw new Error(`设定不存在：${settingId}`)
    state.settings.splice(index, 1)
  },

  async organizeSettings(_bookId: string, text: string) {
    await delay(600)
    if (!text.trim()) throw new Error('设定草稿不能为空')
    return organizeSettingText(text)
  },

  async listForeshadowings(bookId: string, status?: ForeshadowStatus) {
    await delay(140)
    return clone(
      state.foreshadowings.filter(
        (item) => item.book_id === bookId && (status === undefined || item.status === status),
      ),
    )
  },

  async createForeshadowing(bookId: string, input: ForeshadowingInput) {
    await delay(140)
    const now = new Date().toISOString()
    const foreshadowing: Foreshadowing = {
      id: createId('fs'),
      book_id: bookId,
      title: input.title,
      status: input.status ?? 'open',
      planted_chapter_id: input.planted_chapter_id,
      planted_excerpt: input.planted_excerpt ?? '',
      planned_payoff: input.planned_payoff ?? '',
      related_clues: (input.related_clues ?? []).map((clue) => withOffsets(clue, state.chapters)),
      created_at: now,
      updated_at: now,
    }
    state.foreshadowings.push(foreshadowing)
    return clone(foreshadowing)
  },

  async updateForeshadowing(foreshadowingId: string, patch: ForeshadowingPatch) {
    await delay(140)
    const foreshadowing = state.foreshadowings.find((item) => item.id === foreshadowingId)
    if (!foreshadowing) throw new Error(`伏笔不存在：${foreshadowingId}`)
    const { related_clues: clues, ...rest } = patch
    Object.assign(foreshadowing, rest)
    if (clues) foreshadowing.related_clues = clues.map((clue) => withOffsets(clue, state.chapters))
    foreshadowing.updated_at = new Date().toISOString()
    return clone(foreshadowing)
  },

  async getTimeline(bookId: string) {
    await delay(140)
    const order = new Map(sortedChapters(bookId).map((chapter, index) => [chapter.id, index]))
    return clone(
      state.timeline
        .filter((event) => event.book_id === bookId)
        .sort((a, b) => (order.get(a.chapter_id) ?? 0) - (order.get(b.chapter_id) ?? 0) || a.order - b.order),
    )
  },

  async query(bookId: string, question: string): Promise<QueryResponse> {
    await delay(700)
    const terms = extractTerms(question)
    const hits: { chapter: Chapter; start: number; end: number; text: string; score: number }[] = []

    for (const chapter of sortedChapters(bookId)) {
      for (const sentence of splitSentences(chapter.content)) {
        const score = terms.reduce((sum, term) => sum + (sentence.text.includes(term) ? 1 : 0), 0)
        if (score > 0) hits.push({ chapter, ...sentence, score })
      }
    }

    const top = hits
      .sort((a, b) => b.score - a.score || a.chapter.sort_order - b.chapter.sort_order || a.start - b.start)
      .slice(0, 3)
      .sort((a, b) => a.chapter.sort_order - b.chapter.sort_order || a.start - b.start)

    if (top.length === 0) {
      return { answer: '在你目前的正文里，没有找到与这个问题直接相关的段落。', citations: [] }
    }

    const titles = [...new Set(top.map((hit) => hit.chapter.title))]
    return {
      answer: `根据你的正文，相关内容集中在${titles.join('、')}。下面是原文引用，我没有添加正文之外的情节。`,
      citations: top.map((hit) => ({
        chapter_id: hit.chapter.id,
        start_offset: hit.start,
        end_offset: hit.end,
        excerpt: hit.text,
      })),
    }
  },

  async getMemoryContext(bookId: string, chapterId: string, queryText?: string): Promise<MemoryContext> {
    await delay(160)
    const chapter = requireChapter(chapterId)
    if (chapter.book_id !== bookId) throw new Error('章节不存在')
    const tail = chapter.content.slice(-600)
    const layers = [
      {
        id: 'working',
        label: '当前章工作记忆',
        priority: 10,
        chars: tail.length,
        cap: 2400,
        truncated: chapter.content.length > 600,
        skipped: !tail,
        text: `【当前章工作记忆】第${chapter.sort_order}章《${chapter.title}》\n${tail}`,
      },
      {
        id: 'facts',
        label: '长期事实',
        priority: 20,
        chars: 0,
        cap: 2600,
        truncated: false,
        skipped: true,
        text: '',
      },
      {
        id: 'retrieval',
        label: '检索召回',
        priority: 70,
        chars: 0,
        cap: 3200,
        truncated: false,
        skipped: !queryText,
        text: queryText ? `【检索召回（原文片段，按需使用）】\n[回忆1] ${queryText}` : '',
      },
    ]
    const used = layers.reduce((sum, layer) => sum + layer.chars, 0)
    return {
      book_id: Number(bookId),
      chapter_id: Number(chapterId),
      chapter_sort_order: chapter.sort_order,
      generated_at: new Date().toISOString(),
      budget: {
        total_chars: 12000,
        used_chars: used,
        remaining_chars: 12000 - used,
        approx_tokens: Math.ceil(used / 1.5),
        chars_per_token: 1.5,
      },
      layers,
      prompt: layers.map((layer) => layer.text).filter(Boolean).join('\n\n'),
    }
  },

  async listBookResources(bookId: string, asOfChapter?: number) {
    await delay(140)
    return aggregateResources(bookId, asOfChapter)
  },

  async listCharacterResources(characterId: string, asOfChapter?: number) {
    await delay(140)
    const character = state.characters.find((item) => item.id === characterId)
    if (!character) throw new Error(`人物不存在：${characterId}`)
    return aggregateResources(character.book_id, asOfChapter, { type: 'character', id: characterId })
  },

  async getChapterSnapshot(chapterId: string) {
    await delay(140)
    const chapter = requireChapter(chapterId)
    // 只有第一章视为分析过，其余返回 null，让面板走 /state 兜底
    if (chapter.sort_order !== 1) return null
    return clone(buildMockSnapshot(chapter.book_id, chapter, 'snapshot'))
  },

  async getBookState(bookId: string, atChapter: number) {
    await delay(140)
    const chapter = sortedChapters(bookId).find((item) => item.sort_order === atChapter)
    if (!chapter) throw new Error('该章节不存在')
    return buildMockSnapshot(bookId, chapter, 'computed')
  },

  async previewImport(file: File, options?: { encoding?: string }) {
    await delay(200)
    const decoded = await decodeImportFile(file, options?.encoding)
    const title = suggestedTitleFromName(file.name)
    const chapters = splitImportText(decoded.text, 'auto')
    return {
      encoding: decoded.encoding,
      encoding_fallback: decoded.fallback,
      total_chars: decoded.text.length,
      suggested_title: title,
      chapters: chapters.map((chapter, index) => ({
        index: index + 1,
        title: chapter.title,
        char_count: chapter.content.length,
        preview: chapter.content.replace(/\s+/g, ' ').slice(0, 80),
      })),
      warnings: decoded.warnings,
    }
  },

  async importBook(file: File, input: { title?: string; split: 'auto' | 'single'; encoding?: string }) {
    return importBookImpl(file, input)
  },

  async startImportJob(
    file: File,
    input: { title?: string; split: 'auto' | 'single'; encoding?: string },
  ): Promise<ImportJobStart> {
    const result = await importBookImpl(file, input)
    const jobId = createId('import')
    importJobs.set(jobId, {
      status: 'done',
      progress: { ...emptyProgress(result.chapters_created), completed: result.chapters_created },
      message: '导入完成',
      result,
    })
    return {
      job_id: jobId,
      total: result.chapters_created,
      encoding: input.encoding ?? 'utf-8',
      suggested_title: result.chapters_created > 0 ? file.name.replace(/\.[^.]+$/, '') : '',
      warnings: result.warnings,
    }
  },

  async getImportJob(jobId: string): Promise<ImportJob> {
    const job = importJobs.get(jobId)
    if (!job) throw new Error('任务不存在')
    return clone(job)
  },

  async resumeJob(jobId: string): Promise<ResumeJobResult> {
    const job = importJobs.get(jobId)
    if (!job) throw new Error('任务不存在')
    if (job.status === 'done') throw new Error('任务已结束，无需续跑')
    job.status = 'done'
    job.result = job.result ?? null
    return { status: 'done' }
  },
}
