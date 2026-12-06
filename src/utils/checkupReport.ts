/** 体检报告的筛选与统计展示逻辑（纯函数，便于单测） */
import type {
  ChapterAnalysisStatus,
  CheckupChapterReport,
  CheckupReport,
  CheckupTopIssue,
  IssueSeverity,
} from '../types/api'

export const ANALYSIS_STATUS_LABEL: Record<ChapterAnalysisStatus, string> = {
  analyzed: '已分析',
  stale: '正文已变',
  unanalyzed: '未分析',
}

export const ANALYSIS_STATUS_HINT: Record<ChapterAnalysisStatus, string> = {
  analyzed: '',
  stale: '正文已变化，建议重新体检',
  unanalyzed: '尚未分析',
}

export interface CheckupFilters {
  severity: IssueSeverity | 'all'
  type: string
  status: ChapterAnalysisStatus | 'all'
}

export const DEFAULT_CHECKUP_FILTERS: CheckupFilters = {
  severity: 'all',
  type: 'all',
  status: 'all',
}

/** 按出现过的类型动态生成筛选项，数量多的在前，同数量按类型名 */
export function collectIssueTypes(report: CheckupReport): string[] {
  const counts = report.summary.by_type
  return Object.keys(counts).sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0) || a.localeCompare(b))
}

/** 严重度与类型作用在 issue 上；章节状态用章节状态表判断，避免条目不携带状态 */
export function filterTopIssues(
  issues: CheckupTopIssue[],
  filters: CheckupFilters,
  statusByChapterId: Map<string, ChapterAnalysisStatus>,
): CheckupTopIssue[] {
  return issues.filter((issue) => {
    if (filters.severity !== 'all' && issue.severity !== filters.severity) return false
    if (filters.type !== 'all' && issue.type !== filters.type) return false
    if (filters.status !== 'all') {
      const status = issue.chapter_id ? statusByChapterId.get(issue.chapter_id) : undefined
      if (status !== filters.status) return false
    }
    return true
  })
}

/** 章节按状态筛选；严重度/类型只影响各章 top_issues 与全书重点问题 */
export function filterChapterTopIssues(
  chapters: CheckupChapterReport[],
  filters: CheckupFilters,
): CheckupChapterReport[] {
  return chapters
    .filter((chapter) => filters.status === 'all' || chapter.analysis_status === filters.status)
    .map((chapter) => ({
      ...chapter,
      top_issues: filterTopIssues(chapter.top_issues, { ...filters, status: 'all' }, new Map()),
    }))
}

export function hasActiveFilters(filters: CheckupFilters): boolean {
  return filters.severity !== 'all' || filters.type !== 'all' || filters.status !== 'all'
}

/** 报告里每章只展示摘要开头 100–120 字，超出截断加省略号 */
export function truncateSummary(text: string, max = 110): string {
  const trimmed = text.trim()
  if (trimmed.length <= max) return trimmed
  return `${trimmed.slice(0, max)}…`
}
