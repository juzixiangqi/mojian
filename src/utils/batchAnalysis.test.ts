import { describe, expect, it } from 'vitest'
import type { AnalysisCandidateChapter, JobProgress } from '../types/api'
import {
  defaultSelectedIds,
  estimateCalls,
  isJobFinished,
  isSelectable,
  progressPercent,
  selectedChapterIds,
} from './batchAnalysis'

function chapter(id: string, contentChanged: boolean): AnalysisCandidateChapter {
  return {
    id,
    title: `第 ${id} 章`,
    sort_order: Number(id),
    word_count: 100,
    analyzed_at: contentChanged ? null : '2026-01-01T00:00:00Z',
    content_changed: contentChanged,
  }
}

const progress = (patch: Partial<JobProgress> = {}): JobProgress => ({
  total: 10,
  completed: 0,
  failed: 0,
  current_chapter_id: null,
  current_chapter_title: null,
  issues_found: 0,
  ...patch,
})

describe('全书体检选择逻辑', () => {
  it('默认只勾选正文有变化的章节', () => {
    const selected = defaultSelectedIds([chapter('1', true), chapter('2', false), chapter('3', true)])
    expect([...selected].sort()).toEqual(['1', '3'])
  })

  it('候选为 0 时默认不勾选任何章节', () => {
    expect(defaultSelectedIds([chapter('1', false), chapter('2', false)]).size).toBe(0)
  })

  it('已分析且未变化的章节只在打开“包含已分析”后可选中', () => {
    const unchanged = chapter('2', false)
    expect(isSelectable(unchanged, false)).toBe(false)
    expect(isSelectable(unchanged, true)).toBe(true)
    expect(isSelectable(chapter('1', true), false)).toBe(true)
  })

  it('预估调用数按每章 3 次计算（事实 + 校对 + 摘要）', () => {
    expect(estimateCalls(0)).toBe(0)
    expect(estimateCalls(1)).toBe(3)
    expect(estimateCalls(3)).toBe(9)
  })

  it('提交时按候选顺序生成章节 id，并过滤不可选项', () => {
    const chapters = [chapter('3', true), chapter('1', true), chapter('2', false)]
    const selected = new Set(['1', '2', '3'])
    expect(selectedChapterIds(chapters, selected, false)).toEqual(['3', '1'])
    expect(selectedChapterIds(chapters, selected, true)).toEqual(['3', '1', '2'])
    expect(selectedChapterIds(chapters, new Set(), true)).toEqual([])
  })
})

describe('批量进度展示逻辑', () => {
  it('按 completed + failed 计算百分比并取整', () => {
    expect(progressPercent(progress({ total: 3, completed: 0 }))).toBe(0)
    expect(progressPercent(progress({ total: 3, completed: 1 }))).toBe(33)
    expect(progressPercent(progress({ total: 4, completed: 2, failed: 1 }))).toBe(75)
    expect(progressPercent(progress({ total: 2, completed: 2 }))).toBe(100)
  })

  it('总数缺失或超出进度时不越界', () => {
    expect(progressPercent(progress({ total: 0 }))).toBe(0)
    expect(progressPercent(progress({ total: 2, completed: 5 }))).toBe(100)
  })

  it('done / error / canceled 视为已结束，其他状态继续轮询', () => {
    expect(isJobFinished('done')).toBe(true)
    expect(isJobFinished('error')).toBe(true)
    expect(isJobFinished('canceled')).toBe(true)
    expect(isJobFinished('pending')).toBe(false)
    expect(isJobFinished('running')).toBe(false)
  })
})
