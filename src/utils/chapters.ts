/** 章节 id → 标题 / 序号 的小工具，供各面板展示与跳转使用 */
import { useMemo } from 'react'
import { useBookStore } from '../store/useBookStore'
import type { ChapterSummary } from '../types/api'

export function useChapterMap(): Map<string, ChapterSummary> {
  const chapters = useBookStore((state) => state.chapters)
  return useMemo(() => new Map(chapters.map((chapter) => [chapter.id, chapter])), [chapters])
}

export function chapterTitle(chapters: Map<string, ChapterSummary>, chapterId: string): string {
  return chapters.get(chapterId)?.title ?? '未知章节'
}

/** 章节序号（从 1 开始，按 sort_order 排列），用于「自第 N 章起」 */
export function chapterOrdinal(chapters: Map<string, ChapterSummary>, chapterId: string): number | null {
  const index = sortedChapters(chapters).findIndex((chapter) => chapter.id === chapterId)
  return index >= 0 ? index + 1 : null
}

export function chapterByOrdinal(chapters: Map<string, ChapterSummary>, ordinal: number): ChapterSummary | null {
  return sortedChapters(chapters)[ordinal - 1] ?? null
}

function sortedChapters(chapters: Map<string, ChapterSummary>): ChapterSummary[] {
  return [...chapters.values()].sort((a, b) => a.sort_order - b.sort_order)
}
