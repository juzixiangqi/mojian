/** 全书体检的纯逻辑：默认勾选、可选性、预估调用数与进度百分比 */
import type { AnalysisCandidateChapter, JobProgress, JobStatus } from '../types/api'

/** 默认只勾选正文有变化的章节 */
export function defaultSelectedIds(chapters: AnalysisCandidateChapter[]): Set<string> {
  return new Set(chapters.filter((chapter) => chapter.content_changed).map((chapter) => chapter.id))
}

/** 未分析/正文有变化的章节默认可选；已分析且未变化的需要打开「包含已分析章节」 */
export function isSelectable(chapter: AnalysisCandidateChapter, includeAnalyzed: boolean): boolean {
  return includeAnalyzed || chapter.content_changed
}

/** 按勾选与可选性生成请求章节 id，保持候选列表顺序并过滤不可选项 */
export function selectedChapterIds(
  chapters: AnalysisCandidateChapter[],
  selected: Set<string>,
  includeAnalyzed: boolean,
): string[] {
  return chapters
    .filter((chapter) => selected.has(chapter.id) && isSelectable(chapter, includeAnalyzed))
    .map((chapter) => chapter.id)
}

/** 每章约 3 次 LLM 调用（事实抽取 + 一致性校对 + 章节摘要） */
export function estimateCalls(chapterCount: number): number {
  return Math.max(0, chapterCount) * 3
}

/** 以 completed + failed 占总数的比例展示，clamp 到 0-100 */
export function progressPercent(progress: JobProgress): number {
  if (progress.total <= 0) return 0
  const settled = Math.min(progress.total, progress.completed + progress.failed)
  return Math.max(0, Math.min(100, Math.round((settled / progress.total) * 100)))
}

export function isJobFinished(status: JobStatus): boolean {
  return status === 'done' || status === 'error' || status === 'canceled'
}
