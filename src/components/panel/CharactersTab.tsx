/** 人物 Tab：列表 / 关系图谱两种视图 → 详情（基本信息 + 事实时间线 + 出场章节 + 关系） */
import { useEffect, useRef } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useBookStore } from '../../store/useBookStore'
import { useCharacterStore } from '../../store/useCharacterStore'
import { jumpToText } from '../../store/useJumpStore'
import type { Character } from '../../types/api'
import { chapterOrdinal, chapterTitle, useChapterMap } from '../../utils/chapters'
import { EmptyState } from '../common/EmptyState'
import { CharacterGraph } from './CharacterGraph'

function CharacterDetail({ character }: { character: Character }) {
  const chapters = useChapterMap()
  const chapterList = useBookStore((state) => state.chapters)
  const factsAsOf = useCharacterStore((state) => state.factsAsOf)
  const loadFactsAsOf = useCharacterStore((state) => state.loadFactsAsOf)
  const clearFactsAsOf = useCharacterStore((state) => state.clearFactsAsOf)
  const closeDetail = useCharacterStore((state) => state.closeDetail)

  const facts = [...character.facts].sort((a, b) => a.valid_from_chapter - b.valid_from_chapter)

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <button
          type="button"
          onClick={closeDetail}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-[13px] text-muted hover:bg-hover hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" />
          人物列表
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <h2 className="font-serif text-[20px] text-ink">{character.name}</h2>
        {character.role || character.aliases.length > 0 ? (
          <p className="mt-1 text-[12px] text-muted">
            {[character.role, character.aliases.length > 0 ? `又称 ${character.aliases.join('、')}` : '']
              .filter(Boolean)
              .join(' · ')}
          </p>
        ) : null}
        {character.description ? (
          <p className="mt-3 text-[13px] leading-relaxed text-ink">{character.description}</p>
        ) : null}

        <section className="mt-6">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[12px] text-muted">事实时间线</h3>
            <label className="flex items-center gap-1.5 text-[12px] text-muted">
              视角
              <select
                value={factsAsOf?.chapter ?? ''}
                onChange={(event) => {
                  const value = event.target.value
                  if (!value) clearFactsAsOf()
                  else void loadFactsAsOf(character.id, Number(value))
                }}
                className="rounded-md border border-border bg-bg px-1.5 py-1 text-[12px] text-ink outline-none focus:border-info"
              >
                <option value="">全部事实</option>
                {chapterList.map((chapter) => (
                  // 后端 facts 的 valid_from_chapter 用的是章节 sort_order，这里保持一致
                  <option key={chapter.id} value={chapter.sort_order}>
                    截至第 {chapter.sort_order} 章
                  </option>
                ))}
              </select>
            </label>
          </div>

          {factsAsOf ? (
            <div className="mt-2 rounded-md border border-border bg-bg p-2.5">
              <p className="text-[12px] text-muted">截至第 {factsAsOf.chapter} 章</p>
              {factsAsOf.facts.length === 0 ? (
                <p className="mt-1 text-[13px] text-muted">这一章还没有记录到该人物的事实。</p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {factsAsOf.facts.map((fact) => (
                    <li key={fact.id} className="text-[13px] text-ink">
                      {fact.attribute}：{fact.value}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          {facts.length === 0 ? (
            <p className="mt-2 text-[13px] text-muted">还没有记录到事实。</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {facts.map((fact) => (
                <li key={fact.id} className="rounded-md border border-border bg-bg p-2.5">
                  <p className="text-[13px] leading-relaxed text-ink">
                    {fact.attribute}：{fact.value}
                    <span className="text-muted">
                      （自第 {fact.valid_from_chapter} 章起
                      {fact.valid_to_chapter === null ? '' : `，至第 ${fact.valid_to_chapter} 章止`}）
                    </span>
                  </p>
                  {fact.source_chapter_id ? (
                    <button
                      type="button"
                      onClick={() => jumpToText(fact.source_chapter_id, 0, 0)}
                      className="mt-1 text-[12px] text-muted hover:text-ink hover:underline"
                    >
                      来源：{chapterTitle(chapters, fact.source_chapter_id)}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-6">
          <h3 className="text-[12px] text-muted">出场章节</h3>
          {character.appearance_chapter_ids.length === 0 ? (
            <p className="mt-2 text-[13px] text-muted">暂无出场记录。</p>
          ) : (
            <ul className="mt-2 flex flex-wrap gap-2">
              {character.appearance_chapter_ids.map((chapterId) => {
                const ordinal = chapterOrdinal(chapters, chapterId)
                return (
                  <li key={chapterId}>
                    <button
                      type="button"
                      onClick={() => jumpToText(chapterId, 0, 0)}
                      className="rounded-md border border-border px-2 py-1 text-[12px] text-ink hover:bg-hover"
                    >
                      {ordinal === null ? '' : `第 ${ordinal} 章 · `}
                      {chapterTitle(chapters, chapterId)}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section className="mt-6">
          <h3 className="text-[12px] text-muted">关系</h3>
          {character.relations.length === 0 ? (
            <p className="mt-2 text-[13px] text-muted">还没有记录到人物之间的关系。</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {character.relations.map((relation) => {
                const peer =
                  relation.from_character_id === character.id ? relation.to_name : relation.from_name
                return (
                  <li key={relation.id} className="rounded-md border border-border bg-bg p-2.5">
                    <p className="text-[13px] leading-relaxed text-ink">
                      {peer}
                      <span className="text-muted"> · {relation.label}</span>
                    </p>
                    {relation.description ? (
                      <p className="mt-1 text-[12px] leading-relaxed text-muted">{relation.description}</p>
                    ) : null}
                    {relation.source_chapter_id ? (
                      <button
                        type="button"
                        onClick={() => jumpToText(relation.source_chapter_id, 0, 0)}
                        className="mt-1 text-[12px] text-muted hover:text-ink hover:underline"
                      >
                        来源：{chapterTitle(chapters, relation.source_chapter_id)}
                      </button>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}

export function CharactersTab() {
  const bookId = useBookStore((state) => state.book?.id ?? null)
  const list = useCharacterStore((state) => state.list)
  const detail = useCharacterStore((state) => state.detail)
  const loading = useCharacterStore((state) => state.loading)
  const error = useCharacterStore((state) => state.error)
  const loadList = useCharacterStore((state) => state.loadList)
  const openDetail = useCharacterStore((state) => state.openDetail)
  const view = useCharacterStore((state) => state.view)
  const setView = useCharacterStore((state) => state.setView)
  const relations = useCharacterStore((state) => state.relations)
  const relationsLoading = useCharacterStore((state) => state.relationsLoading)
  const relationsError = useCharacterStore((state) => state.relationsError)
  const loadRelations = useCharacterStore((state) => state.loadRelations)

  const requestedRef = useRef<string | null>(null)

  useEffect(() => {
    if (!bookId || requestedRef.current === bookId) return
    requestedRef.current = bookId
    void loadList(bookId)
  }, [bookId, loadList])

  /** 图谱按需加载全书关系 */
  useEffect(() => {
    if (!bookId || view !== 'graph') return
    void loadRelations(bookId)
  }, [bookId, view, loadRelations])

  if (detail) return <CharacterDetail character={detail} />

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3 pb-2">
        <div className="flex items-baseline gap-2">
          <h2 className="text-[12px] text-muted">人物</h2>
          <span className="text-[12px] text-muted">{list.length > 0 ? `${list.length} 位` : ''}</span>
        </div>

        <div className="flex items-center gap-1 rounded-md border border-border p-0.5">
          {(['list', 'graph'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={view === mode}
              onClick={() => setView(mode)}
              className={`rounded px-2 py-0.5 text-[12px] ${
                view === mode ? 'bg-hover text-ink' : 'text-muted hover:text-ink'
              }`}
            >
              {mode === 'list' ? '列表' : '图谱'}
            </button>
          ))}
        </div>
      </header>

      {view === 'graph' ? (
        <div className="min-h-0 flex-1 px-3 pb-4">
          {relationsLoading && relations.length === 0 ? (
            <p className="px-2 py-6 text-[13px] text-muted">加载中…</p>
          ) : null}

          {!relationsLoading && !relationsError && relations.length === 0 ? (
            <EmptyState
              title="还没有人物之间的关系。"
              hint="写清两个人的关系后，我会在这里把它们连起来。"
            />
          ) : null}

          {relations.length > 0 && list.length > 0 ? (
            <CharacterGraph
              characters={list}
              relations={relations}
              onSelect={(characterId) => void openDetail(characterId)}
            />
          ) : null}

          {relationsError ? <p className="mt-3 px-2 text-[12px] text-error">{relationsError}</p> : null}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
          {loading && list.length === 0 ? <p className="px-2 py-6 text-[13px] text-muted">加载中…</p> : null}

          {!loading && list.length === 0 ? (
            <EmptyState title="还没有人物。" hint="写到一个新角色时，我会在这里为你建卡。" />
          ) : null}

          <ul className="space-y-2">
            {list.map((character) => (
              <li key={character.id}>
                <button
                  type="button"
                  onClick={() => void openDetail(character.id)}
                  className="block w-full rounded-md border border-border bg-bg p-3 text-left hover:bg-hover"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-serif text-[16px] text-ink">{character.name}</span>
                    {character.aliases.length > 0 ? (
                      <span className="shrink-0 text-[12px] text-muted">{character.aliases.join('、')}</span>
                    ) : null}
                  </div>
                  {character.description ? (
                    <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-muted">
                      {character.description}
                    </p>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>

          {error ? <p className="mt-3 px-2 text-[12px] text-error">{error}</p> : null}
        </div>
      )}
    </div>
  )
}
