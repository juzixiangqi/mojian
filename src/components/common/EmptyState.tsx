/** 列表空状态：一句话引导，不放插画 */
interface EmptyStateProps {
  title: string
  hint?: string
}

export function EmptyState({ title, hint }: EmptyStateProps) {
  return (
    <div className="px-6 py-12 text-center">
      <p className="font-serif text-[15px] leading-relaxed text-ink">{title}</p>
      {hint ? <p className="mt-2 text-[13px] leading-relaxed text-muted">{hint}</p> : null}
    </div>
  )
}
