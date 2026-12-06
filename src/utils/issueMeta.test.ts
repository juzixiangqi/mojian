import { describe, expect, it } from 'vitest'
import type { Issue } from '../types/api'
import {
  buildForeshadowTitle,
  issueMarkClass,
  resolveIssueLabel,
  resolveIssueVisual,
  sortIssues,
} from './issueMeta'

function issue(patch: Partial<Issue>): Issue {
  return {
    id: 'i-1',
    chapter_id: 'ch-1',
    type: 'logic',
    severity: 'low',
    start_offset: 0,
    end_offset: 2,
    excerpt: '原文',
    message: '提示',
    evidence: [],
    status: 'open',
    ...patch,
  }
}

describe('未知 issue 类型兜底', () => {
  it('插件自定义类型按 info 呈现，标签回落为原始 type', () => {
    expect(resolveIssueVisual('long_paragraph')).toBe('info')
    expect(resolveIssueLabel('long_paragraph')).toBe('long_paragraph')
    expect(issueMarkClass('long_paragraph')).toBe('issue-mark issue-mark--info')
  })

  it('已知类型映射保持稳定', () => {
    expect(resolveIssueVisual('fact_conflict')).toBe('error')
    expect(resolveIssueVisual('timeline')).toBe('error')
    expect(resolveIssueVisual('repetition')).toBe('info')
    expect(resolveIssueVisual('foreshadow_suggestion')).toBe('foreshadow')
    expect(resolveIssueVisual('resource')).toBe('error')
    expect(resolveIssueLabel('resource')).toBe('资源矛盾')
    expect(resolveIssueLabel('pov')).toBe('视角越界')
    expect(resolveIssueLabel('foreshadow_suggestion')).toBe('疑似伏笔')
  })
})

describe('审阅排序与标题', () => {
  it('先按严重程度再按正文位置', () => {
    const sorted = sortIssues([
      issue({ id: 'low-late', severity: 'low', start_offset: 90 }),
      issue({ id: 'high-late', severity: 'high', start_offset: 50 }),
      issue({ id: 'high-early', severity: 'high', start_offset: 10 }),
      issue({ id: 'medium', severity: 'medium', start_offset: 5 }),
    ])
    expect(sorted.map((item) => item.id)).toEqual(['high-early', 'high-late', 'medium', 'low-late'])
  })

  it('排序不修改入参数组', () => {
    const input = [issue({ id: 'a', severity: 'low', start_offset: 9 }), issue({ id: 'b', severity: 'high' })]
    sortIssues(input)
    expect(input.map((item) => item.id)).toEqual(['a', 'b'])
  })

  it('伏笔标题超过 16 字截断并加省略号', () => {
    expect(buildForeshadowTitle('  铜钥匙的深齿痕  ')).toBe('铜钥匙的深齿痕')
    expect(buildForeshadowTitle('一二三四五六七八九十一二三四五六七')).toBe('一二三四五六七八九十一二三四五六…')
  })
})
