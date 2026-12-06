/**
 * 账本视图的数据装配规则：
 * - 资源余额始终来自实时接口，不用快照里分析时点的 resources；
 * - 快照只提供来源、计数、人物事实、关系、未回收伏笔与 issue 统计；
 * - 分析前没有快照（404）时退回 /state 即时计算；
 * - 章节摘要单独走 /summary，不影响资源与快照；
 * - 三部分各自失败互不影响，错误分别交给面板展示。
 */
import type { ChapterDigest, ChapterSnapshot, ResourceBalance } from '../types/api'
import type { MoJianApi } from '../services/api'
import { toMessage } from './format'

export type LedgerClient = Pick<
  MoJianApi,
  'getChapterSnapshot' | 'getBookState' | 'listBookResources' | 'getChapterSummary'
>

export interface LedgerView {
  snapshot: ChapterSnapshot | null
  snapshotError: string | null
  resources: ResourceBalance[]
  resourcesError: string | null
  /** 分析前没有摘要时为 null（后端 404 已在 API 层转成 null） */
  summary: ChapterDigest | null
  summaryError: string | null
}

export async function loadLedgerView(
  client: LedgerClient,
  bookId: string,
  chapterId: string,
  chapterNo: number,
): Promise<LedgerView> {
  const [snapshotResult, resourcesResult, summaryResult] = await Promise.allSettled([
    client.getChapterSnapshot(chapterId).then((snapshot) => snapshot ?? client.getBookState(bookId, chapterNo)),
    client.listBookResources(bookId, chapterNo),
    client.getChapterSummary(chapterId),
  ])

  return {
    snapshot: snapshotResult.status === 'fulfilled' ? snapshotResult.value : null,
    snapshotError: snapshotResult.status === 'rejected' ? toMessage(snapshotResult.reason) : null,
    resources: resourcesResult.status === 'fulfilled' ? resourcesResult.value : [],
    resourcesError: resourcesResult.status === 'rejected' ? toMessage(resourcesResult.reason) : null,
    summary: summaryResult.status === 'fulfilled' ? summaryResult.value : null,
    summaryError: summaryResult.status === 'rejected' ? toMessage(summaryResult.reason) : null,
  }
}
