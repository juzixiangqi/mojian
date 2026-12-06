/** 人物 Tab：列表 / 关系图谱两种视图 → 详情（基本信息 + 事实时间线 + 出场章节 + 关系） */
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { api } from '../../services/api'
import { useBookStore } from '../../store/useBookStore'
import { useCharacterStore } from '../../store/useCharacterStore'
import { jumpToText } from '../../store/useJumpStore'
import type { Character, CharacterFact, ResourceBalance } from '../../types/api'
import { chapterOrdinal, chapterTitle, useChapterMap } from '../../utils/chapters'
import { toMessage } from '../../utils/format'
import { EmptyState } from '../common/EmptyState'
import { ResourceList } from '../common/ResourceList'
import { CharacterGraph } from './CharacterGraph'

const FIELD_CLASS =
  'mt-1 w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-info'
const LABEL_CLASS = 'block text-[12px] text-muted'
const PRIMARY_BUTTON =
  'rounded-md border border-ink px-3 py-1.5 text-[13px] text-ink hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50'
const GHOST_BUTTON =
  'flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink'
const DANGER_BUTTON = 'rounded-md px-2 py-1 text-[12px] text-error hover:bg-hover'

/** 事实编辑草稿：章节在表单里用字符串保存，提交时再转数字 */
interface FactDraft {
  value: string
  from: string
  to: string
}

/** 别名输入用中英文逗号或顿号分隔 */
function parseAliases(text: string): string[] {
  return text
    .split(/[,，、]/)
    .map((alias) => alias.trim())
    .filter(Boolean)
}

function FactEditor({
  draft,
  submitLabel,
  submitDisabled,
  onChange,
  onSave,
  onCancel,
  saving,
}: {
  draft: FactDraft
  submitLabel: string
  /** 新增事实时属性为空也要挡住提交 */
  submitDisabled?: boolean
  onChange: (draft: FactDraft) => void
  onSave: () => void
  onCancel: () => void
  saving: boolean
}) {
  const chapterList = useBookStore((state) => state.chapters)
  const from = Number(draft.from)
  const to = draft.to ? Number(draft.to) : null
  const rangeInvalid = to !== null && Number.isFinite(from) && to < from

  return (
    <div className="space-y-2 rounded-md border border-info bg-bg p-2.5">
      <label className={LABEL_CLASS}>
        事实内容
        <textarea
          value={draft.value}
          rows={2}
          onChange={(event) => onChange({ ...draft, value: event.target.value })}
          className={`${FIELD_CLASS} font-serif leading-relaxed`}
        />
      </label>

      <div className="flex gap-2">
        <label className={`${LABEL_CLASS} flex-1`}>
          自第几章起
          <select
            value={draft.from}
            onChange={(event) => onChange({ ...draft, from: event.target.value })}
            className={FIELD_CLASS}
          >
            {chapterList.map((chapter) => (
              <option key={chapter.id} value={chapter.sort_order}>
                第 {chapter.sort_order} 章 · {chapter.title}
              </option>
            ))}
          </select>
        </label>

        <label className={`${LABEL_CLASS} flex-1`}>
          到第几章止
          <select
            value={draft.to}
            onChange={(event) => onChange({ ...draft, to: event.target.value })}
            className={FIELD_CLASS}
          >
            <option value="">至今有效</option>
            {chapterList.map((chapter) => (
              <option key={chapter.id} value={chapter.sort_order}>
                第 {chapter.sort_order} 章
              </option>
            ))}
          </select>
        </label>
      </div>

      {rangeInvalid ? <p className="text-[12px] text-error">失效章节不能早于生效章节。</p> : null}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onSave}
          disabled={saving || submitDisabled || !draft.value.trim() || rangeInvalid}
          className={PRIMARY_BUTTON}
        >
          {submitLabel}
        </button>
        <button type="button" onClick={onCancel} className={GHOST_BUTTON}>
          取消
        </button>
      </div>
    </div>
  )
}

function CharacterDetail({ character }: { character: Character }) {
  const chapters = useChapterMap()
  const chapterList = useBookStore((state) => state.chapters)
  const currentSortOrder = useBookStore((state) => state.chapter?.sort_order ?? 1)
  const factsAsOf = useCharacterStore((state) => state.factsAsOf)
  const loadFactsAsOf = useCharacterStore((state) => state.loadFactsAsOf)
  const clearFactsAsOf = useCharacterStore((state) => state.clearFactsAsOf)
  const closeDetail = useCharacterStore((state) => state.closeDetail)
  const saving = useCharacterStore((state) => state.saving)
  const mutationError = useCharacterStore((state) => state.mutationError)
  const saveCharacter = useCharacterStore((state) => state.saveCharacter)
  const saveFact = useCharacterStore((state) => state.saveFact)
  const addFact = useCharacterStore((state) => state.addFact)
  const removeFact = useCharacterStore((state) => state.removeFact)
  const clearMutationError = useCharacterStore((state) => state.clearMutationError)

  const [editingProfile, setEditingProfile] = useState(false)
  const [aliasText, setAliasText] = useState('')
  const [description, setDescription] = useState('')
  const [editingFactId, setEditingFactId] = useState<string | null>(null)
  const [factDraft, setFactDraft] = useState<FactDraft | null>(null)
  const [creatingFact, setCreatingFact] = useState(false)
  const [newFact, setNewFact] = useState<FactDraft & { attribute: string }>({
    attribute: '',
    value: '',
    from: '1',
    to: '',
  })
  const [confirmingFactId, setConfirmingFactId] = useState<string | null>(null)
  const [resources, setResources] = useState<ResourceBalance[] | null>(null)
  const [resourceError, setResourceError] = useState<string | null>(null)

  /** 详情刷新（修正成功）或切换人物时收起编辑态，避免旧草稿落在新数据上 */
  useEffect(() => {
    setEditingProfile(false)
    setEditingFactId(null)
    setFactDraft(null)
    setCreatingFact(false)
    setConfirmingFactId(null)
    clearMutationError()
  }, [character, clearMutationError])

  /** 名下资源按当前章取余额；加载失败也要让作者看到原因 */
  useEffect(() => {
    let cancelled = false
    setResourceError(null)
    setResources(null)
    void api
      .listCharacterResources(character.id, currentSortOrder)
      .then((list) => {
        if (!cancelled) setResources(list)
      })
      .catch((error: unknown) => {
        if (!cancelled) setResourceError(toMessage(error))
      })
    return () => {
      cancelled = true
    }
  }, [character.id, currentSortOrder])

  const facts = [...character.facts].sort((a, b) => a.valid_from_chapter - b.valid_from_chapter)

  const startProfileEdit = () => {
    setAliasText(character.aliases.join('，'))
    setDescription(character.description)
    setEditingProfile(true)
  }

  const submitProfile = () => {
    void saveCharacter(character.id, {
      aliases: parseAliases(aliasText),
      description: description.trim(),
    })
  }

  const startFactEdit = (fact: CharacterFact) => {
    setConfirmingFactId(null)
    setCreatingFact(false)
    setEditingFactId(fact.id)
    setFactDraft({
      value: fact.value,
      from: String(fact.valid_from_chapter),
      to: fact.valid_to_chapter === null ? '' : String(fact.valid_to_chapter),
    })
  }

  const submitFact = () => {
    if (!editingFactId || !factDraft) return
    const from = Number(factDraft.from)
    const to = factDraft.to ? Number(factDraft.to) : null
    if (!factDraft.value.trim() || !Number.isFinite(from) || (to !== null && to < from)) return
    void saveFact(editingFactId, {
      value: factDraft.value.trim(),
      valid_from_chapter: from,
      valid_to_chapter: to,
    })
  }

  const startCreateFact = () => {
    setEditingFactId(null)
    setConfirmingFactId(null)
    setCreatingFact(true)
    setNewFact({ attribute: '', value: '', from: String(currentSortOrder), to: '' })
  }

  const submitNewFact = () => {
    const attribute = newFact.attribute.trim()
    const from = Number(newFact.from)
    const to = newFact.to ? Number(newFact.to) : undefined
    if (!attribute || !newFact.value.trim() || !Number.isFinite(from)) return
    if (to !== undefined && to < from) return
    void addFact(character.id, {
      attribute,
      value: newFact.value.trim(),
      valid_from_chapter: from,
      valid_to_chapter: to,
    })
  }

  const removeFactNow = (factId: string) => {
    setConfirmingFactId(null)
    void removeFact(factId)
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <button type="button" onClick={closeDetail} className={GHOST_BUTTON}>
          <ArrowLeft className="h-4 w-4" />
          人物列表
        </button>
        {editingProfile ? null : (
          <button type="button" onClick={startProfileEdit} className={`ml-auto ${GHOST_BUTTON}`}>
            编辑资料
          </button>
        )}
      </div>

      {/* 修正失败时把后端原因原样展示，不静默吞掉 */}
      {mutationError ? (
        <p className="shrink-0 border-b border-border bg-bg px-4 py-2 text-[12px] text-error">{mutationError}</p>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <h2 className="font-serif text-[20px] text-ink">{character.name}</h2>

        {editingProfile ? (
          <div className="mt-3 space-y-3">
            <label className={LABEL_CLASS}>
              别名（逗号分隔）
              <input
                value={aliasText}
                placeholder="例如：档案员，小砚"
                onChange={(event) => setAliasText(event.target.value)}
                className={FIELD_CLASS}
              />
            </label>
            <label className={LABEL_CLASS}>
              描述
              <textarea
                value={description}
                rows={4}
                onChange={(event) => setDescription(event.target.value)}
                className={`${FIELD_CLASS} font-serif leading-relaxed`}
              />
            </label>
            <div className="flex items-center gap-2">
              <button type="button" onClick={submitProfile} disabled={saving} className={PRIMARY_BUTTON}>
                保存
              </button>
              <button type="button" onClick={() => setEditingProfile(false)} className={GHOST_BUTTON}>
                取消
              </button>
            </div>
          </div>
        ) : (
          <>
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
          </>
        )}

        <section className="mt-6">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[12px] text-muted">事实时间线</h3>
            <div className="flex items-center gap-2">
              <button type="button" onClick={startCreateFact} className={GHOST_BUTTON}>
                新增事实
              </button>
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
          </div>

          {creatingFact ? (
            <div className="mt-2 space-y-2 rounded-md border border-info bg-bg p-2.5">
              <label className={LABEL_CLASS}>
                属性
                <input
                  value={newFact.attribute}
                  placeholder="例如：身份 / 旧伤"
                  onChange={(event) => setNewFact({ ...newFact, attribute: event.target.value })}
                  className={FIELD_CLASS}
                />
              </label>
              <FactEditor
                draft={newFact}
                submitLabel="创建"
                submitDisabled={!newFact.attribute.trim()}
                onChange={(draft) => setNewFact({ ...draft, attribute: newFact.attribute })}
                onSave={submitNewFact}
                onCancel={() => setCreatingFact(false)}
                saving={saving}
              />
            </div>
          ) : null}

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
                  {editingFactId === fact.id && factDraft ? (
                    <FactEditor
                      draft={factDraft}
                      submitLabel="保存"
                      onChange={setFactDraft}
                      onSave={submitFact}
                      onCancel={() => {
                        setEditingFactId(null)
                        setFactDraft(null)
                      }}
                      saving={saving}
                    />
                  ) : (
                    <>
                      <p className="text-[13px] leading-relaxed text-ink">
                        {fact.attribute}：{fact.value}
                        <span className="text-muted">
                          （自第 {fact.valid_from_chapter} 章起
                          {fact.valid_to_chapter === null ? '' : `，至第 ${fact.valid_to_chapter} 章止`}）
                        </span>
                      </p>
                      <div className="mt-1 flex items-center gap-2">
                        {fact.source_chapter_id ? (
                          <button
                            type="button"
                            onClick={() => jumpToText(fact.source_chapter_id, 0, 0)}
                            className="text-[12px] text-muted hover:text-ink hover:underline"
                          >
                            来源：{chapterTitle(chapters, fact.source_chapter_id)}
                          </button>
                        ) : null}
                        <div className="ml-auto flex items-center gap-1">
                          <button type="button" onClick={() => startFactEdit(fact)} className={GHOST_BUTTON}>
                            编辑
                          </button>
                          {confirmingFactId === fact.id ? (
                            <button
                              type="button"
                              onClick={() => removeFactNow(fact.id)}
                              disabled={saving}
                              className={DANGER_BUTTON}
                            >
                              确认删除
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmingFactId(fact.id)}
                              className={DANGER_BUTTON}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {resourceError ? (
          <section className="mt-6">
            <h3 className="text-[12px] text-muted">名下资源</h3>
            <p className="mt-2 text-[12px] leading-relaxed text-error">{resourceError}</p>
          </section>
        ) : resources && resources.length > 0 ? (
          <section className="mt-6">
            <h3 className="text-[12px] text-muted">名下资源</h3>
            <div className="mt-2">
              <ResourceList items={resources} showHolder={false} />
            </div>
          </section>
        ) : null}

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
