/**
 * IssueHighlight：根据 issues 数据用 Decoration 在正文上画标注线。
 * 只加样式，不改动文字本身，也不影响排版；文档变化时标注跟随文字移动。
 */
import { Extension } from '@tiptap/core'
import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Issue } from '../../types/api'
import { issueMarkClass } from '../../utils/issueMeta'
import { buildTextSegments, docToPlainText, type TextSegment } from '../offsets'

interface IssueHighlightState {
  issues: Issue[]
  /** 跳转定位时的高亮范围（纯文本偏移） */
  flash: { from: number; to: number } | null
  decorations: DecorationSet
}

type IssueHighlightMeta =
  | { type: 'setIssues'; issues: Issue[] }
  | { type: 'flash'; from: number; to: number }
  | { type: 'clearFlash' }

export const issueHighlightKey = new PluginKey<IssueHighlightState>('issueHighlight')

const LOOKAROUND = 200

/**
 * 把后端给出的偏移解析成当前正文里的范围。
 * 优先使用偏移本身；若正文在分析之后被编辑过，则退回按摘录重新查找。
 */
export function resolveTextRange(
  plain: string,
  range: { start: number; end: number; excerpt?: string },
): { from: number; to: number } | null {
  const { start, end, excerpt } = range

  if (start >= 0 && end > start && plain.slice(start, end) === excerpt) return { from: start, to: end }

  if (excerpt) {
    const near = plain.indexOf(excerpt, Math.max(0, start - LOOKAROUND))
    if (near >= 0 && near <= end + LOOKAROUND) return { from: near, to: near + excerpt.length }
    const anywhere = plain.indexOf(excerpt)
    if (anywhere >= 0) return { from: anywhere, to: anywhere + excerpt.length }
  }

  if (start >= 0 && end > start && end <= plain.length) return { from: start, to: end }
  return null
}

function resolveIssueRange(plain: string, issue: Issue): { from: number; to: number } | null {
  return resolveTextRange(plain, { start: issue.start_offset, end: issue.end_offset, excerpt: issue.excerpt })
}

/** 行内标注不能跨节点，这里按文本节点切片后逐段添加 */
function addRangeDecorations(
  decorations: Decoration[],
  segments: TextSegment[],
  from: number,
  to: number,
  attrs: Record<string, string>,
): void {
  for (const segment of segments) {
    const start = Math.max(from, segment.plainStart)
    const end = Math.min(to, segment.plainStart + segment.length)
    if (start >= end) continue
    decorations.push(
      Decoration.inline(
        segment.pmStart + (start - segment.plainStart),
        segment.pmStart + (end - segment.plainStart),
        attrs,
      ),
    )
  }
}

function buildDecorations(doc: PMNode, issues: Issue[], flash: { from: number; to: number } | null): DecorationSet {
  const segments = buildTextSegments(doc)
  const plain = docToPlainText(doc)
  const decorations: Decoration[] = []

  for (const issue of issues) {
    if (issue.status !== 'open') continue
    const range = resolveIssueRange(plain, issue)
    if (!range) continue
    addRangeDecorations(decorations, segments, range.from, range.to, {
      class: issueMarkClass(issue.type),
      'data-issue-id': issue.id,
    })
  }

  if (flash) addRangeDecorations(decorations, segments, flash.from, flash.to, { class: 'issue-flash' })

  return DecorationSet.create(doc, decorations)
}

export const IssueHighlight = Extension.create({
  name: 'issueHighlight',

  addProseMirrorPlugins() {
    return [
      new Plugin<IssueHighlightState>({
        key: issueHighlightKey,
        state: {
          init: () => ({ issues: [], flash: null, decorations: DecorationSet.empty }),
          apply: (tr, prev, _oldState, newState) => {
            const meta = tr.getMeta(issueHighlightKey) as IssueHighlightMeta | undefined

            if (meta?.type === 'setIssues') {
              return {
                issues: meta.issues,
                flash: prev.flash,
                decorations: buildDecorations(newState.doc, meta.issues, prev.flash),
              }
            }
            if (meta?.type === 'flash') {
              const flash = { from: meta.from, to: meta.to }
              return { issues: prev.issues, flash, decorations: buildDecorations(newState.doc, prev.issues, flash) }
            }
            if (meta?.type === 'clearFlash') {
              return { issues: prev.issues, flash: null, decorations: buildDecorations(newState.doc, prev.issues, null) }
            }
            if (tr.docChanged) {
              return { ...prev, decorations: prev.decorations.map(tr.mapping, tr.doc) }
            }
            return prev
          },
        },
        props: {
          decorations: (state) => issueHighlightKey.getState(state)?.decorations ?? DecorationSet.empty,
        },
      }),
    ]
  },
})

/** 用最新的 issues 重建标注（只发 meta 事务，不会触发保存） */
export function setEditorIssues(editor: Editor, issues: Issue[]): void {
  editor.view.dispatch(editor.state.tr.setMeta(issueHighlightKey, { type: 'setIssues', issues }))
}

/** 高亮一段正文（纯文本偏移），用于从列表跳转到正文位置 */
export function flashEditorRange(editor: Editor, from: number, to: number): void {
  editor.view.dispatch(editor.state.tr.setMeta(issueHighlightKey, { type: 'flash', from, to }))
}

export function clearEditorFlash(editor: Editor): void {
  editor.view.dispatch(editor.state.tr.setMeta(issueHighlightKey, { type: 'clearFlash' }))
}
