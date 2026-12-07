/**
 * API 层抽象：业务代码只依赖这里的 MoJianApi 接口。
 * 未设置 VITE_API_BASE 时使用 mock 实现，设置后走 HTTP 实现（${VITE_API_BASE}/api）。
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
import { httpApi } from './http'
import { mockApi } from './mock/api'

/** 与 API 契约 v1.0 一一对应的方法集合 */
export interface MoJianApi {
  // 书籍与章节
  listBooks(): Promise<Book[]>
  createBook(input: CreateBookInput): Promise<Book>
  listChapters(bookId: string): Promise<ChapterSummary[]>
  createChapter(bookId: string, input: CreateChapterInput): Promise<ChapterSummary>
  getChapter(chapterId: string): Promise<Chapter>
  /**
   * 保存正文。传 baseUpdatedAt 走乐观锁，版本不一致时抛 ChapterConflictError；
   * 不传（或传 null）表示强制覆盖。
   */
  saveChapterContent(chapterId: string, content: string, baseUpdatedAt?: string | null): Promise<SaveContentResult>

  // 分析任务与审阅
  analyzeChapter(chapterId: string): Promise<AnalyzeJob>
  getJob(jobId: string): Promise<Job>
  listIssues(chapterId: string): Promise<Issue[]>
  updateIssueStatus(issueId: string, status: IssueStatus): Promise<Issue>

  // 人物
  listCharacters(bookId: string): Promise<CharacterSummary[]>
  getCharacter(characterId: string): Promise<Character>
  getCharacterFacts(characterId: string, asOfChapter: number): Promise<CharacterFact[]>
  /** 全书人物关系，用于人物图谱 */
  listRelations(bookId: string): Promise<CharacterRelation[]>
  updateCharacter(characterId: string, patch: CharacterPatch): Promise<Character>
  addCharacterFact(characterId: string, input: CharacterFactInput): Promise<CharacterFact>
  /** 修正一条事实；只提交改动的字段，null 表示取消失效章节 */
  updateCharacterFact(factId: string, patch: CharacterFactPatch): Promise<CharacterFact>
  deleteCharacterFact(factId: string): Promise<void>

  // 世界观设定
  listSettings(bookId: string): Promise<Setting[]>
  createSetting(bookId: string, input: SettingInput): Promise<Setting>
  updateSetting(settingId: string, patch: SettingPatch): Promise<Setting>
  deleteSetting(settingId: string): Promise<void>
  /** 把自由书写的设定草稿交给模型整理；只返回候选，不落库 */
  organizeSettings(bookId: string, text: string): Promise<SettingDraft[]>

  // 伏笔
  listForeshadowings(bookId: string, status?: ForeshadowStatus): Promise<Foreshadowing[]>
  createForeshadowing(bookId: string, input: ForeshadowingInput): Promise<Foreshadowing>
  updateForeshadowing(foreshadowingId: string, patch: ForeshadowingPatch): Promise<Foreshadowing>

  // 时间线与问答
  // 时间线
  getTimeline(bookId: string): Promise<TimelineEvent[]>
  query(bookId: string, question: string): Promise<QueryResponse>
  /** 当前章写作时会注入模型的分层记忆与预算；query 用于补充检索召回 */
  getMemoryContext(bookId: string, chapterId: string, query?: string): Promise<MemoryContext>

  // 资源账本与章节状态
  listBookResources(bookId: string, asOfChapter?: number): Promise<ResourceBalance[]>
  listCharacterResources(characterId: string, asOfChapter?: number): Promise<ResourceBalance[]>
  /** 分析前没有快照时后端返回 404，这里转成 null，交给调用方走 /state 兜底 */
  getChapterSnapshot(chapterId: string): Promise<ChapterSnapshot | null>
  getBookState(bookId: string, atChapter: number): Promise<ChapterSnapshot>

  // TXT 导入
  /** 上传文件做识别与拆章预览；encoding 可用来自动识别失败后手动指定 */
  previewImport(file: File, options?: { encoding?: string }): Promise<ImportPreview>
  importBook(
    file: File,
    input: { title?: string; split: 'auto' | 'single'; encoding?: string },
  ): Promise<ImportResult>
  /** 长篇小说分批导入：立即返回任务，轮询 getImportJob 获取进度/结果 */
  startImportJob(
    file: File,
    input: { title?: string; split: 'auto' | 'single'; encoding?: string },
  ): Promise<ImportJobStart>
  getImportJob(jobId: string): Promise<ImportJob>
  /** 从中断处继续导入或批量分析 */
  resumeJob(jobId: string): Promise<ResumeJobResult>

  // 全书体检（批量分析）
  getAnalysisCandidates(bookId: string): Promise<AnalysisCandidates>
  /** 不传 chapter_ids 表示由后端按内容指纹自动挑候选章节 */
  startBatchAnalysis(
    bookId: string,
    input: { chapter_ids?: string[]; include_analyzed?: boolean },
  ): Promise<BatchAnalyzeJob>
  cancelJob(jobId: string): Promise<CancelJobResult>

  // 体检报告
  getCheckupReport(bookId: string): Promise<CheckupReport>

  /** 章节摘要；分析前没有摘要时后端 404，这里转成 null */
  getChapterSummary(chapterId: string): Promise<ChapterDigest | null>
}

const apiBase = import.meta.env.VITE_API_BASE as string | undefined

/** 当前是否运行在 mock 数据上 */
export const IS_MOCK = !apiBase

export const api: MoJianApi = IS_MOCK ? mockApi : httpApi
