/** 字数统计：去除空白后的字符数（假设后端使用同一规则） */
export function countWords(text: string): number {
  return text.replace(/\s+/g, '').length
}

/** ISO 时间 → HH:mm，用于状态栏「已保存 14:32」 */
export function formatClock(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/** 统一把异常转成可展示的一句话 */
export function toMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** 展示原文摘录时补上直角引号；摘录本身已带引号则不再重复 */
export function quoteExcerpt(excerpt: string): string {
  const trimmed = excerpt.trim()
  if (trimmed.startsWith('「') || trimmed.startsWith('『')) return trimmed
  return `「${trimmed}」`
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}
