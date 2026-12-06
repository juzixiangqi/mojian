import { describe, expect, it } from 'vitest'
import type { CheckupChapterReport, CheckupReport, CheckupTopIssue } from '../types/api'
import {
  collectIssueTypes,
  DEFAULT_CHECKUP_FILTERS,
  filterChapterTopIssues,
  filterTopIssues,
  hasActiveFilters,
  truncateSummary,
} from './checkupReport'

function issue(id: string, type: string, severity: CheckupTopIssue['severity'], chapterId?: string): CheckupTopIssue {
  return {
    id,
    type,
    severity,
    message: '',
    excerpt: '',
    start_offset: 0,
    end_offset: 0,
    status: 'open',
    chapter_id: chapterId,
  }
}

function chapter(
  id: string,
  status: CheckupChapterReport['analysis_status'],
  topIssues: CheckupTopIssue[],
): CheckupChapterReport {
  return {
    chapter_id: id,
    title: `第 ${id} 章`,
    sort_order: Number(id),
    word_count: 100,
    analysis_status: status,
    analyzed_at: status === 'unanalyzed' ? null : '2026-01-01T00:00:00Z',
    open_issues: topIssues.length,
    by_severity: { high: 0, medium: 0, low: 0 },
    by_type: {},
    summary: status === 'unanalyzed' ? null : '本章摘要',
    summary_stale: false,
    top_issues: topIssues,
  }
}

const statusByChapter = new Map<string, CheckupChapterReport['analysis_status']>([
  ['1', 'analyzed'],
  ['2', 'stale'],
  ['3', 'unanalyzed'],
])

const bookIssues = [
  issue('a', 'fact_conflict', 'high', '1'),
  issue('b', 'logic', 'high', '2'),
  issue('c', 'foreshadow_suggestion', 'low', '1'),
  issue('d', 'logic', 'medium', '3'),
]

const report = {
  summary: {
    total_chapters: 3,
    analyzed: 1,
    stale: 1,
    unanalyzed: 1,
    open_issues: 4,
    by_severity: { high: 2, medium: 1, low: 1 },
    by_type: { fact_conflict: 1, logic: 2, foreshadow_suggestion: 1 },
  },
} as unknown as CheckupReport

describe('体检报告筛选', () => {
  it('默认筛选保留全部并按原顺序输出', () => {
    expect(filterTopIssues(bookIssues, DEFAULT_CHECKUP_FILTERS, statusByChapter).map((item) => item.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
  })

  it('按严重度筛选', () => {
    const filters = { ...DEFAULT_CHECKUP_FILTERS, severity: 'high' as const }
    expect(filterTopIssues(bookIssues, filters, statusByChapter).map((item) => item.id)).toEqual(['a', 'b'])
  })

  it('按类型筛选', () => {
    const filters = { ...DEFAULT_CHECKUP_FILTERS, type: 'logic' }
    expect(filterTopIssues(bookIssues, filters, statusByChapter).map((item) => item.id)).toEqual(['b', 'd'])
  })

  it('类型 + 章节状态组合筛选', () => {
    const filters = { ...DEFAULT_CHECKUP_FILTERS, type: 'logic', status: 'stale' as const }
    expect(filterTopIssues(bookIssues, filters, statusByChapter).map((item) => item.id)).toEqual(['b'])
  })

  it('章节状态筛选同时作用于章节列表与各章 top_issues', () => {
    const chapters = [
      chapter('1', 'analyzed', [issue('a', 'fact_conflict', 'high'), issue('c', 'foreshadow_suggestion', 'low')]),
      chapter('2', 'stale', [issue('b', 'logic', 'high')]),
      chapter('3', 'unanalyzed', [issue('d', 'logic', 'medium')]),
    ]
    const staleOnly = filterChapterTopIssues(chapters, { ...DEFAULT_CHECKUP_FILTERS, status: 'stale' })
    expect(staleOnly.map((item) => item.chapter_id)).toEqual(['2'])

    const highOnly = filterChapterTopIssues(chapters, { ...DEFAULT_CHECKUP_FILTERS, severity: 'high' })
    expect(highOnly.map((item) => item.chapter_id)).toEqual(['1', '2', '3'])
    expect(highOnly[0].top_issues.map((item) => item.id)).toEqual(['a'])
    expect(highOnly[2].top_issues).toEqual([])
  })

  it('筛选无结果时返回空数组', () => {
    const filters = { ...DEFAULT_CHECKUP_FILTERS, severity: 'high' as const, status: 'unanalyzed' as const }
    expect(filterTopIssues(bookIssues, filters, statusByChapter)).toEqual([])
    expect(filterChapterTopIssues([chapter('1', 'analyzed', [])], filters)).toEqual([])
  })

  it('类型筛选项按出现次数降序生成', () => {
    expect(collectIssueTypes(report)).toEqual(['logic', 'fact_conflict', 'foreshadow_suggestion'])
  })

  it('识别是否存在生效筛选', () => {
    expect(hasActiveFilters(DEFAULT_CHECKUP_FILTERS)).toBe(false)
    expect(hasActiveFilters({ ...DEFAULT_CHECKUP_FILTERS, type: 'logic' })).toBe(true)
  })

  it('章节摘要截断到 100–120 字，短文本原样保留', () => {
    expect(truncateSummary('  短摘要  ')).toBe('短摘要')
    const long = '字'.repeat(200)
    const truncated = truncateSummary(long)
    expect(truncated).toHaveLength(111)
    expect(truncated.endsWith('…')).toBe(true)
  })
})
