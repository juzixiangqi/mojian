/**
 * 账本视图的数据装配规则：
 * - 资源余额始终来自实时接口，不用快照里分析时点的 resources；
 * - 快照只提供来源、计数、人物事实、关系、未回收伏笔与 issue 统计；
 * - 分析前没有快照（404）时退回 /state 即时计算；
 * - 两部分各自失败互不影响，错误分别交给面板展示。
 */
import type { ChapterSnapshot, ResourceBalance } from '../types/api'
import type { MoJianApi } from '../services/api'
import { toMessage } from './format'

export type LedgerClient = Pick<MoJianApi, 'getChapterSnapshot' | 'getBookState' | 'listBookResources'>

export interface LedgerView {
  snapshot: ChapterSnapshot | null
  snapshotError: string | null
  resources: ResourceBalance[]
  resourcesError: string | null
}

export async function loadLedgerView(
  client: LedgerClient,
  bookId: string,
  chapterId: string,
  chapterNo: number,
): Promise<LedgerView> {
  const [snapshotResult, resourcesResult] = await Promise.allSettled([
    client.getChapterSnapshot(chapterId).then((snapshot) => snapshot ?? client.getBookState(bookId, chapterNo)),
    client.listBookResources(bookId, chapterNo),
  ])

  return {
    snapshot: snapshotResult.status === 'fulfilled' ? snapshotResult.value : null,
    snapshotError: snapshotResult.status === 'rejected' ? toMessage(snapshotResult.reason) : null,
    resources: resourcesResult.status === 'fulfilled' ? resourcesResult.value : [],
    resourcesError: resourcesResult.status === 'rejected' ? toMessage(resourcesResult.reason) : null,
  }
}
