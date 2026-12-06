/**
 * 账本 Tab：资源用实时账本，来源/计数/人物事实/关系/伏笔/issue 统计用分析时快照。
 * 只通过 PanelProps 拿数据，不接触核心 store；快照缺失时用 /state 兜底。
 */
import { useEffect, useState } from 'react'
import type { PanelProps } from '../../plugins/types'
import { api } from '../../services/api'
import { loadLedgerView, type LedgerView } from '../../utils/ledger'
import { formatClock } from '../../utils/format'
import { resolveIssueLabel, SEVERITY_LABEL } from '../../utils/issueMeta'
import { EmptyState } from '../common/EmptyState'
import { ResourceList } from '../common/ResourceList'

/** 后端快照里的 severity 是 error | warning | info */
const SNAPSHOT_SEVERITY_LABEL: Record<string, string> = {
  error: SEVERITY_LABEL.high,
  warning: SEVERITY_LABEL.medium,
  info: SEVERITY_LABEL.low,
}

const SECTION_TITLE_CLASS = 'text-[12px] text-muted'
const BADGE_CLASS = 'rounded border border-border px-1.5 py-0.5 text-[11px] text-muted'

export function LedgerTab({ bookId, chapterId, chapter }: PanelProps) {
  const [view, setView] = useState<LedgerView | null>(null)
  const [loading, setLoading] = useState(false)
  const [openCharacterId, setOpenCharacterId] = useState<string | null>(null)

  const chapterNo = chapter?.sort_order ?? null

  useEffect(() => {
    if (!bookId || !chapterId || chapterNo === null) return
    let cancelled = false
    setLoading(true)
    setView(null)
    setOpenCharacterId(null)

    void loadLedgerView(api, bookId, chapterId, chapterNo).then((next) => {
      if (cancelled) return
      setView(next)
      setLoading(false)
    })

    return () => {
      cancelled = true
    }
  }, [bookId, chapterId, chapterNo])

  const snapshot = view?.snapshot ?? null
  const resources = view?.resources ?? []
  const digest = view?.summary ?? null
  const issueTypes = snapshot
    ? Object.entries(snapshot.issues.by_type).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    : []
  const issueSeverities = snapshot
    ? Object.entries(snapshot.issues.by_severity).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    : []

  return (
    <div className="flex h-full flex-col">
      <header className="shrink-0 border-b border-border px-4 py-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-[12px] text-muted">本章状态</h2>
          {snapshot ? (
            <span
              className={`rounded border px-1.5 py-0.5 text-[11px] ${
                snapshot.source === 'snapshot' ? 'border-border text-muted' : 'border-warning text-warning'
              }`}
            >
              {snapshot.source === 'snapshot' ? '快照' : '即时计算'}
            </span>
          ) : null}
        </div>

        {snapshot ? (
          <>
            <p className="mt-1 text-[12px] text-muted">
              {snapshot.source === 'snapshot' ? '分析时生成' : '按已写章节即时计算'} ·{' '}
              {formatClock(snapshot.generated_at)}
            </p>
            <p className="mt-1 text-[12px] text-muted">
              人物 {snapshot.characters.length} · 关系 {snapshot.relations.length} · 未回收伏笔{' '}
              {snapshot.foreshadowings.length} · 问题 {snapshot.issues.total}
            </p>
          </>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-3">
        {loading && !view ? <p className="px-1 py-6 text-[13px] text-muted">加载中…</p> : null}

        <section>
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2">
              <h3 className={SECTION_TITLE_CLASS}>本章摘要</h3>
              {digest ? <span className={BADGE_CLASS}>分析生成</span> : null}
            </div>
            {digest ? <span className={SECTION_TITLE_CLASS}>{formatClock(digest.generated_at)}</span> : null}
          </div>
          <div className="mt-2">
            {view?.summaryError ? (
              <p className="px-1 text-[12px] leading-relaxed text-error">{view.summaryError}</p>
            ) : !digest ? (
              <p className="px-1 text-[13px] text-muted">本章还没有摘要，完成一次分析后会生成。</p>
            ) : (
              <div className="space-y-2 rounded-md border border-border bg-bg px-3 py-2">
                {digest.stale ? (
                  <p className="text-[12px] leading-relaxed text-warning">
                    正文已变化，摘要可能已过期，重新分析后更新。
                  </p>
                ) : null}
                {digest.summary ? (
                  <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-ink">{digest.summary}</p>
                ) : null}

                {digest.key_events.length > 0 ? (
                  <div>
                    <p className={SECTION_TITLE_CLASS}>关键事件</p>
                    <ul className="mt-1 space-y-0.5">
                      {digest.key_events.map((event) => (
                        <li key={event} className="text-[12px] leading-relaxed text-ink">
                          · {event}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {digest.characters.length > 0 ? (
                  <div>
                    <p className={SECTION_TITLE_CLASS}>人物变化</p>
                    <ul className="mt-1 space-y-0.5">
                      {digest.characters.map((character) => (
                        <li key={`${character.name}-${character.change}`} className="text-[12px] leading-relaxed">
                          <span className="text-ink">{character.name}</span>
                          <span className="text-muted">：{character.change}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {digest.open_threads.length > 0 ? (
                  <div>
                    <p className={SECTION_TITLE_CLASS}>未收线索</p>
                    <ul className="mt-1 space-y-0.5">
                      {digest.open_threads.map((thread) => (
                        <li key={thread} className="text-[12px] leading-relaxed text-muted">
                          · {thread}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </section>

        <section className="mt-5">
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2">
              <h3 className={SECTION_TITLE_CLASS}>资源账本</h3>
              <span className={BADGE_CLASS}>实时账本</span>
            </div>
            <span className={SECTION_TITLE_CLASS}>{resources.length > 0 ? `${resources.length} 项` : ''}</span>
          </div>
          <div className="mt-2">
            {view?.resourcesError ? (
              <p className="px-1 text-[12px] leading-relaxed text-error">{view.resourcesError}</p>
            ) : resources.length === 0 ? (
              <EmptyState
                title="还没有记录到资源的增减。"
                hint="写到钱、物资、通行许可这类收支时，我会把它们记成账。"
              />
            ) : (
              <ResourceList items={resources} />
            )}
          </div>
        </section>

        <div className="mt-5 flex items-center gap-2 px-1">
          <span className={SECTION_TITLE_CLASS}>分析时快照</span>
          <span className="h-px flex-1 bg-border" />
        </div>

        {view?.snapshotError ? (
          <p className="mt-2 px-1 text-[12px] leading-relaxed text-error">{view.snapshotError}</p>
        ) : null}

        {snapshot ? (
          <>
            <section className="mt-3">
              <div className="flex items-baseline justify-between gap-2 px-1">
                <h3 className={SECTION_TITLE_CLASS}>人物当前事实</h3>
                <span className={SECTION_TITLE_CLASS}>
                  {snapshot.characters.reduce((sum, item) => sum + item.facts.length, 0)} 条
                </span>
              </div>
              {snapshot.characters.length === 0 ? (
                <p className="mt-2 px-1 text-[13px] text-muted">还没有人物。</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {snapshot.characters.map((character) => {
                    const open = openCharacterId === character.id
                    return (
                      <li key={character.id} className="rounded-md border border-border bg-bg">
                        <button
                          type="button"
                          onClick={() => setOpenCharacterId(open ? null : character.id)}
                          className="flex w-full items-baseline justify-between gap-2 px-3 py-2 text-left hover:bg-hover"
                        >
                          <span className="font-serif text-[14px] text-ink">{character.name}</span>
                          <span className="shrink-0 text-[12px] text-muted">
                            {character.facts.length} 条事实 {open ? '收起' : '展开'}
                          </span>
                        </button>
                        {open ? (
                          <ul className="space-y-1 border-t border-border px-3 py-2">
                            {character.facts.length === 0 ? (
                              <li className="text-[12px] text-muted">这一章还没有有效事实。</li>
                            ) : null}
                            {character.facts.map((fact) => (
                              <li key={fact.id} className="text-[12px] leading-relaxed text-ink">
                                <span className="text-muted">{fact.attribute}：</span>
                                {fact.value}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

            <section className="mt-5">
              <h3 className={`px-1 ${SECTION_TITLE_CLASS}`}>关系</h3>
              {snapshot.relations.length === 0 ? (
                <p className="mt-2 px-1 text-[13px] text-muted">还没有人物关系。</p>
              ) : (
                <ul className="mt-2 space-y-1">
                  {snapshot.relations.map((relation) => (
                    <li key={relation.id} className="rounded-md border border-border bg-bg px-3 py-2">
                      <p className="text-[13px] text-ink">
                        {relation.from_name} → {relation.to_name}
                        <span className="text-muted"> · {relation.label}</span>
                      </p>
                      {relation.description ? (
                        <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{relation.description}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="mt-5">
              <h3 className={`px-1 ${SECTION_TITLE_CLASS}`}>未回收伏笔</h3>
              {snapshot.foreshadowings.length === 0 ? (
                <p className="mt-2 px-1 text-[13px] text-muted">没有未回收的伏笔。</p>
              ) : (
                <ul className="mt-2 space-y-1">
                  {snapshot.foreshadowings.map((item) => (
                    <li key={item.id} className="rounded-md border border-border bg-bg px-3 py-2">
                      <p className="text-[13px] text-ink">{item.title}</p>
                      {item.planned_payoff ? (
                        <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
                          预期回收：{item.planned_payoff}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="mt-5">
              <h3 className={`px-1 ${SECTION_TITLE_CLASS}`}>问题统计</h3>
              {snapshot.issues.total === 0 ? (
                <p className="mt-2 px-1 text-[13px] text-muted">本章还没有发现问题。</p>
              ) : (
                <div className="mt-2 rounded-md border border-border bg-bg px-3 py-2">
                  <ul className="flex flex-wrap gap-x-3 gap-y-1">
                    {issueTypes.map(([type, count]) => (
                      <li key={type} className="text-[12px] text-muted">
                        {resolveIssueLabel(type)} <span className="font-mono text-ink">{count}</span>
                      </li>
                    ))}
                  </ul>
                  <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                    {issueSeverities.map(([severity, count]) => (
                      <li key={severity} className="text-[12px] text-muted">
                        {SNAPSHOT_SEVERITY_LABEL[severity] ?? severity}{' '}
                        <span className="font-mono text-ink">{count}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          </>
        ) : null}

        {!loading && view && !view.snapshot && !view.snapshotError ? (
          <EmptyState title="还没有可展示的章节状态。" hint="先选一章，或写点正文再回来看。" />
        ) : null}
      </div>
    </div>
  )
}
