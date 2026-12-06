/**
 * 章节正文的唯一真相是纯文本：段落之间以 \n 分隔，硬换行也记作 \n。
 * issue 的 start_offset / end_offset 就是这段纯文本上的字符偏移，
 * 这里负责在「纯文本偏移」与「ProseMirror 文档位置」之间换算。
 */
import type { JSONContent } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'

export interface TextSegment {
  /** 文本节点在文档中的起始位置 */
  pmStart: number
  /** 该段文字在章节纯文本中的起始偏移 */
  plainStart: number
  length: number
}

/** 文档 → 章节纯文本（与保存到后端的 content 完全一致） */
export function docToPlainText(doc: PMNode): string {
  return doc.textBetween(0, doc.content.size, '\n', '\n')
}

/** 章节纯文本 → 文档：每一行是一个段落，空行是空段落 */
export function plainTextToDoc(text: string): JSONContent {
  return {
    type: 'doc',
    content: text.split('\n').map((line) =>
      line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' },
    ),
  }
}

/** 遍历所有文本节点，建立偏移映射 */
export function buildTextSegments(doc: PMNode): TextSegment[] {
  const segments: TextSegment[] = []
  let plain = 0
  let blockCount = 0

  doc.forEach((block, blockOffset) => {
    if (blockCount > 0) plain += 1
    blockCount += 1
    block.forEach((child, childOffset) => {
      const pmStart = blockOffset + 1 + childOffset
      if (child.isText) {
        const length = child.text?.length ?? 0
        segments.push({ pmStart, plainStart: plain, length })
        plain += length
      } else if (child.isLeaf) {
        // 硬换行在纯文本里占 1 个字符
        plain += 1
      }
    })
  })

  return segments
}

/** 纯文本偏移 → 文档位置；落在换行符上时取下一个文本段的起点 */
export function plainToPm(segments: TextSegment[], offset: number): number | null {
  for (const segment of segments) {
    if (offset >= segment.plainStart && offset <= segment.plainStart + segment.length) {
      return segment.pmStart + (offset - segment.plainStart)
    }
  }
  for (const segment of segments) {
    if (segment.plainStart > offset) return segment.pmStart
  }
  return null
}

/** 文档位置 → 纯文本偏移 */
export function pmToPlain(segments: TextSegment[], pos: number): number | null {
  for (const segment of segments) {
    if (pos >= segment.pmStart && pos <= segment.pmStart + segment.length) {
      return segment.plainStart + (pos - segment.pmStart)
    }
  }
  for (const segment of segments) {
    if (segment.pmStart > pos) return segment.plainStart
  }
  return null
}
