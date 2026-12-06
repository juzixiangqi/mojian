import type { Issue, IssueSeverity, IssueType } from '../types/api'

/** 标注的视觉分类，对应设计系统里的四种状态色与四种线型 */
export type IssueVisual = 'error' | 'warning' | 'info' | 'foreshadow'

export const ISSUE_TYPE_LABEL: Record<IssueType, string> = {
  fact_conflict: '事实矛盾',
  logic: '逻辑疑点',
  timeline: '时间线冲突',
  resource: '资源矛盾',
  repetition: '重复表达',
  pov: '视角越界',
  foreshadow_suggestion: '疑似伏笔',
}

export const ISSUE_VISUAL: Record<IssueType, IssueVisual> = {
  fact_conflict: 'error',
  logic: 'warning',
  timeline: 'error',
  // 资源矛盾与事实矛盾同级：都是正文与已知设定正面冲突
  resource: 'error',
  repetition: 'info',
  pov: 'info',
  foreshadow_suggestion: 'foreshadow',
}

export const VISUAL_DOT_CLASS: Record<IssueVisual, string> = {
  error: 'bg-error',
  warning: 'bg-warning',
  info: 'bg-info',
  foreshadow: 'bg-foreshadow',
}

export const VISUAL_TEXT_CLASS: Record<IssueVisual, string> = {
  error: 'text-error',
  warning: 'text-warning',
  info: 'text-info',
  foreshadow: 'text-foreshadow',
}

export const VISUAL_BORDER_CLASS: Record<IssueVisual, string> = {
  error: 'border-l-error',
  warning: 'border-l-warning',
  info: 'border-l-info',
  foreshadow: 'border-l-foreshadow',
}

/** 兜底解析：未知类型（如插件自定义 issue）按 info 呈现，标签回落为原始 type，避免样式取值 undefined */
export function resolveIssueVisual(type: string): IssueVisual {
  return ISSUE_VISUAL[type as IssueType] ?? 'info'
}

export function resolveIssueLabel(type: string): string {
  return ISSUE_TYPE_LABEL[type as IssueType] ?? type
}

/** 正文标注用的 class，样式定义在 styles/editor.css */
export function issueMarkClass(type: string): string {
  return `issue-mark issue-mark--${resolveIssueVisual(type)}`
}

export const SEVERITY_RANK: Record<IssueSeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
}

export const SEVERITY_LABEL: Record<IssueSeverity, string> = {
  high: '高',
  medium: '中',
  low: '低',
}

/** 审阅列表排序：先按严重程度，再按正文位置 */
export function sortIssues(issues: Issue[]): Issue[] {
  return [...issues].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.start_offset - b.start_offset,
  )
}

/** 由摘录生成伏笔标题，供「登记为伏笔」时预填 */
export function buildForeshadowTitle(excerpt: string): string {
  const trimmed = excerpt.trim()
  return trimmed.length > 16 ? `${trimmed.slice(0, 16)}…` : trimmed
}
