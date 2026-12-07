/** 独立设定页：自由书写 → AI 整理 → 确认入库；与右侧设定面板共用同一份数据 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Loader2,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { useAppStore } from '../../store/useAppStore'
import { useBookStore } from '../../store/useBookStore'
import { useSettingStore } from '../../store/useSettingStore'
import type { Setting, SettingDraft, SettingInput } from '../../types/api'
import { countWords } from '../../utils/format'
import {
  matchExistingSetting,
  normalizeSettingDrafts,
  parseSettingKeys,
  SETTING_TYPE_OPTIONS,
  settingTypeLabel,
} from '../../utils/settingsOrganize'
import { EmptyState } from '../common/EmptyState'

const FIELD_CLASS =
  'mt-1 w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-info'
const LABEL_CLASS = 'block text-[12px] text-muted'
const GHOST_BUTTON =
  'flex items-center gap-1 rounded-md px-2 py-1 text-[13px] text-muted hover:bg-hover hover:text-ink'
const DANGER_BUTTON = 'rounded-md px-2 py-1 text-[12px] text-error hover:bg-hover'
const PRIMARY_ACTION =
  'flex items-center gap-1.5 rounded-md bg-ink px-3 py-1.5 text-[13px] text-bg hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40'

type PageMode = 'write' | 'review' | 'library'

interface SettingFormValue {
  name: string
  type: string
  keysText: string
  content: string
}

interface OrganizeRow {
  key: string
  value: SettingFormValue
  existing: Setting | null
  selected: boolean
}

function emptyForm(): SettingFormValue {
  return { name: '', type: 'other', keysText: '', content: '' }
}

function formFromSetting(setting: Setting): SettingFormValue {
  return {
    name: setting.name,
    type: setting.type,
    keysText: setting.keys.join('，'),
    content: setting.content,
  }
}

function formFromDraft(draft: SettingDraft): SettingFormValue {
  return {
    name: draft.name,
    type: draft.type,
    keysText: draft.keys.join('，'),
    content: draft.content,
  }
}

function toSettingInput(value: SettingFormValue): SettingInput {
  return {
    name: value.name.trim(),
    type: value.type,
    keys: parseSettingKeys(value.keysText),
    content: value.content.trim(),
  }
}

function readLocalDraft(storageKey: string): string {
  try {
    return window.localStorage.getItem(storageKey) ?? ''
  } catch {
    return ''
  }
}

function SettingFields({
  value,
  onChange,
  contentRows = 4,
}: {
  value: SettingFormValue
  onChange: (next: SettingFormValue) => void
  contentRows?: number
}) {
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_130px]">
        <label className={LABEL_CLASS}>
          名称
          <input
            value={value.name}
            placeholder="例如：雾港"
            onChange={(event) => onChange({ ...value, name: event.target.value })}
            className={FIELD_CLASS}
          />
        </label>
        <label className={LABEL_CLASS}>
          分类
          <select
            value={value.type}
            onChange={(event) => onChange({ ...value, type: event.target.value })}
            className={FIELD_CLASS}
          >
            {SETTING_TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className={LABEL_CLASS}>
        触发词（逗号分隔）
        <input
          value={value.keysText}
          placeholder="例如：雾港，潮汐，灯塔"
          onChange={(event) => onChange({ ...value, keysText: event.target.value })}
          className={FIELD_CLASS}
        />
      </label>
      <label className={LABEL_CLASS}>
        内容
        <textarea
          value={value.content}
          rows={contentRows}
          placeholder="把这个设定的规则写清楚，我会按它来理解故事。"
          onChange={(event) => onChange({ ...value, content: event.target.value })}
          className={`${FIELD_CLASS} font-serif leading-relaxed`}
        />
      </label>
    </div>
  )
}

export function SettingsPage() {
  const book = useBookStore((state) => state.book)
  const bookId = book?.id ?? null
  const setWorkspace = useAppStore((state) => state.setWorkspace)

  const items = useSettingStore((state) => state.items)
  const loading = useSettingStore((state) => state.loading)
  const error = useSettingStore((state) => state.error)
  const mutationError = useSettingStore((state) => state.mutationError)
  const organizing = useSettingStore((state) => state.organizing)
  const organizeError = useSettingStore((state) => state.organizeError)
  const load = useSettingStore((state) => state.load)
  const organize = useSettingStore((state) => state.organize)
  const create = useSettingStore((state) => state.create)
  const update = useSettingStore((state) => state.update)
  const remove = useSettingStore((state) => state.remove)
  const clearMutationError = useSettingStore((state) => state.clearMutationError)

  const [mode, setMode] = useState<PageMode>('write')
  const [rawText, setRawText] = useState('')
  const [hydratedKey, setHydratedKey] = useState<string | null>(null)
  const [rows, setRows] = useState<OrganizeRow[]>([])
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [writing, setWriting] = useState(false)

  const [filter, setFilter] = useState('all')
  const [creating, setCreating] = useState(false)
  const [newValue, setNewValue] = useState<SettingFormValue>(emptyForm())
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingValue, setEditingValue] = useState<SettingFormValue | null>(null)
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const requestedRef = useRef<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const storageKey = bookId ? `mojian.settings.draft.${bookId}` : null

  useEffect(() => {
    if (!bookId || requestedRef.current === bookId) return
    requestedRef.current = bookId
    void load(bookId)
  }, [bookId, load])

  /** 切换书籍时回到自由书写，收起表单与整理结果，避免把 A 书草稿写到 B 书 */
  useEffect(() => {
    setMode('write')
    setRows([])
    setEditingId(null)
    setEditingValue(null)
    setCreating(false)
    setConfirmingDeleteId(null)
    setReviewError(null)
    clearMutationError()
  }, [bookId, clearMutationError])

  /** 自由书写草稿按书保存在本机，离开页面再回来不会丢 */
  useEffect(() => {
    if (!storageKey) return
    setRawText(readLocalDraft(storageKey))
    setHydratedKey(storageKey)
  }, [storageKey])

  useEffect(() => {
    if (!storageKey || hydratedKey !== storageKey) return
    try {
      window.localStorage.setItem(storageKey, rawText)
    } catch {
      // 隐私模式写入失败时忽略，草稿仍在本次会话内可用
    }
  }, [storageKey, hydratedKey, rawText])

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    },
    [],
  )

  const showToast = (message: string) => {
    setToast(message)
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null
      setToast(null)
    }, 3200)
  }

  const visibleItems = useMemo(
    () => (filter === 'all' ? items : items.filter((item) => item.type === filter)),
    [filter, items],
  )

  const reviewGroups = useMemo(
    () =>
      SETTING_TYPE_OPTIONS.map((option) => ({
        ...option,
        rows: rows.filter((row) => row.value.type === option.value),
      })).filter((group) => group.rows.length > 0),
    [rows],
  )

  const selectedCount = rows.filter((row) => row.selected).length
  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const item of items) counts[item.type] = (counts[item.type] ?? 0) + 1
    return counts
  }, [items])

  const runOrganize = async () => {
    if (!bookId || !rawText.trim() || organizing) return
    setReviewError(null)
    clearMutationError()
    // 先拉一次最新设定，匹配现有条目时不会用过期的本地快照
    await load(bookId)
    const drafts = await organize(bookId, rawText)
    if (!drafts) return
    const normalized = normalizeSettingDrafts(drafts)
    if (normalized.length === 0) {
      setReviewError('没有整理出可用的设定，请补充明确的主体和规则后再试。')
      return
    }
    const current = useSettingStore.getState().items
    setRows(
      normalized.map((draft, index) => {
        const existing = matchExistingSetting(draft, current)
        return {
          key: `draft-${index}`,
          value: formFromDraft(draft),
          existing,
          // 更新现有设定默认不勾选，必须由作者主动确认，避免悄悄覆盖原文
          selected: existing === null,
        }
      }),
    )
    setMode('review')
  }

  const updateRow = (key: string, value: SettingFormValue) => {
    setRows((previous) => previous.map((row) => (row.key === key ? { ...row, value } : row)))
  }

  const toggleRow = (key: string) => {
    setRows((previous) =>
      previous.map((row) => (row.key === key ? { ...row, selected: !row.selected } : row)),
    )
  }

  const writeRows = async () => {
    if (!bookId) return
    const chosen = rows.filter((row) => row.selected)
    if (chosen.length === 0) return
    if (chosen.some((row) => !row.value.name.trim())) {
      setReviewError('有选中的条目还没有名称，请补全或取消勾选。')
      return
    }

    setReviewError(null)
    clearMutationError()
    setWriting(true)
    const succeeded = new Set<string>()
    for (const row of chosen) {
      const input = toSettingInput(row.value)
      const ok = row.existing ? await update(row.existing.id, input) : await create(bookId, input)
      if (!ok) break
      succeeded.add(row.key)
    }
    setWriting(false)

    if (succeeded.size > 0) {
      setRows((previous) => previous.filter((row) => !succeeded.has(row.key)))
    }
    if (succeeded.size === chosen.length) {
      showToast(`已写入 ${succeeded.size} 条设定，原文仍保留在自由书写中`)
      setMode('library')
    } else if (succeeded.size > 0) {
      showToast(`已写入 ${succeeded.size} 条，剩余条目写入失败`)
    }
  }

  const beginCreate = () => {
    clearMutationError()
    setEditingId(null)
    setEditingValue(null)
    setConfirmingDeleteId(null)
    setNewValue(emptyForm())
    setCreating(true)
  }

  const saveNew = async () => {
    if (!bookId || !newValue.name.trim()) return
    const ok = await create(bookId, toSettingInput(newValue))
    if (!ok) return
    setCreating(false)
    setNewValue(emptyForm())
    showToast('已新建设定')
  }

  const beginEdit = (item: Setting) => {
    clearMutationError()
    setCreating(false)
    setConfirmingDeleteId(null)
    setEditingId(item.id)
    setEditingValue(formFromSetting(item))
  }

  const saveEdit = async () => {
    if (!editingId || !editingValue || !editingValue.name.trim()) return
    const ok = await update(editingId, toSettingInput(editingValue))
    if (!ok) return
    setEditingId(null)
    setEditingValue(null)
    showToast('设定已保存')
  }

  const deleteItem = async (settingId: string) => {
    const ok = await remove(settingId)
    if (!ok) return
    setConfirmingDeleteId(null)
    if (editingId === settingId) {
      setEditingId(null)
      setEditingValue(null)
    }
    showToast('已删除一条设定')
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-bg">
      <header className="flex shrink-0 items-center gap-4 border-b border-border bg-panel/60 px-6 py-3">
        <button type="button" onClick={() => setWorkspace('write')} className={GHOST_BUTTON}>
          <ArrowLeft className="h-4 w-4" />
          返回写作
        </button>

        <div className="min-w-0">
          <h1 className="font-serif text-[18px] text-ink">设定集</h1>
          <p className="truncate text-[12px] text-muted">
            {book?.title ?? ''} · 与右侧「设定」面板共用同一份数据
          </p>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-0.5 rounded-md border border-border p-0.5">
          <button
            type="button"
            onClick={() => setMode('write')}
            className={`rounded px-3 py-1.5 text-[12px] ${
              mode === 'write' ? 'bg-bg text-ink shadow-panel' : 'text-muted hover:bg-hover hover:text-ink'
            }`}
          >
            自由书写
          </button>
          {rows.length > 0 ? (
            <button
              type="button"
              onClick={() => setMode('review')}
              className={`rounded px-3 py-1.5 text-[12px] ${
                mode === 'review' ? 'bg-bg text-ink shadow-panel' : 'text-muted hover:bg-hover hover:text-ink'
              }`}
            >
              整理结果 · {rows.length}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setMode('library')}
            className={`rounded px-3 py-1.5 text-[12px] ${
              mode === 'library' ? 'bg-bg text-ink shadow-panel' : 'text-muted hover:bg-hover hover:text-ink'
            }`}
          >
            设定库 · {items.length}
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1">
        {mode === 'write' ? (
          <div className="flex h-full flex-col">
            <div className="mx-auto flex min-h-0 w-full max-w-[1000px] flex-1 flex-col px-10 pt-8 pb-6">
              <div className="flex shrink-0 items-start justify-between gap-6">
                <div>
                  <h2 className="font-serif text-[22px] text-ink">自由书写</h2>
                  <p className="mt-1 max-w-[560px] text-[13px] leading-relaxed text-muted">
                    先按你的习惯写，不必分类。人物、地点、道具、势力、体系都可以混在一起；写完点「AI
                    整理」，再逐条确认入库。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void runOrganize()}
                  disabled={!rawText.trim() || organizing}
                  className={PRIMARY_ACTION}
                >
                  {organizing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {organizing ? '整理中…' : 'AI 整理'}
                </button>
              </div>

              {organizeError ? <p className="mt-3 text-[12px] text-error">{organizeError}</p> : null}
              {reviewError ? <p className="mt-3 text-[12px] text-error">{reviewError}</p> : null}

              <textarea
                value={rawText}
                onChange={(event) => setRawText(event.target.value)}
                placeholder={
                  '例如：\n\n【地点】雾港\n终年有雾，潮汐表由灯塔档案员保管。\n\n【势力】潮汐会\n控制港口的暗线，成员以铜钥匙为信物。'
                }
                className="mt-5 min-h-0 flex-1 resize-none rounded-lg border border-border bg-panel/50 px-8 py-6 font-serif text-[16px] leading-[2] text-ink outline-none focus:border-info"
              />

              <div className="mt-3 flex shrink-0 items-center justify-between gap-4 text-[12px] text-muted">
                <span>{countWords(rawText)} 字 · 草稿自动保存在本机</span>
                <span>整理只生成草稿，确认后才会写入设定库。</span>
              </div>
            </div>
          </div>
        ) : null}

        {mode === 'review' ? (
          <div className="flex h-full flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
              <div className="mx-auto max-w-[1080px]">
                <div className="rounded-md border border-border bg-panel px-4 py-3 text-[12px] leading-relaxed text-muted">
                  AI 已按现有设定模型归入势力、地点、道具、体系与其他。原文仍保留在自由书写里；
                  标为「更新」的条目默认不勾选，需要你确认后才会覆盖现有设定。
                </div>
                {reviewError ? <p className="mt-3 text-[12px] text-error">{reviewError}</p> : null}
                {mutationError ? <p className="mt-3 text-[12px] text-error">{mutationError}</p> : null}

                <div className="mt-5 space-y-7">
                  {reviewGroups.map((group) => (
                    <section key={group.value}>
                      <h3 className="mb-2 flex items-center gap-2 text-[12px] text-muted">
                        {group.label}
                        <span className="font-mono text-[11px]">{group.rows.length}</span>
                      </h3>
                      <div className="grid gap-3 xl:grid-cols-2">
                        {group.rows.map((row) => (
                          <article
                            key={row.key}
                            className={`rounded-lg border bg-panel p-4 ${
                              row.selected ? 'border-info' : 'border-border opacity-70'
                            }`}
                          >
                            <div className="mb-3 flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={row.selected}
                                onChange={() => toggleRow(row.key)}
                                aria-label={`选择 ${row.value.name || '未命名条目'}`}
                              />
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[11px] ${
                                  row.existing
                                    ? 'border-warning text-warning'
                                    : 'border-success text-success'
                                }`}
                              >
                                {row.existing ? `更新《${row.existing.name}》` : '新建设定'}
                              </span>
                              {row.existing ? (
                                <span className="text-[11px] text-muted">需勾选才会覆盖</span>
                              ) : null}
                            </div>

                            <SettingFields
                              value={row.value}
                              onChange={(value) => updateRow(row.key, value)}
                              contentRows={4}
                            />

                            {row.existing ? (
                              <div className="mt-3 rounded-md border border-border bg-bg px-3 py-2 text-[12px] leading-relaxed text-muted">
                                <p className="text-[11px]">现有内容</p>
                                <p className="mt-1 whitespace-pre-wrap">{row.existing.content || '（暂无内容）'}</p>
                              </div>
                            ) : null}
                          </article>
                        ))}
                      </div>
                    </section>
                  ))}
                </div>
              </div>
            </div>

            <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-border bg-panel px-8 py-3">
              <p className="text-[12px] text-muted">
                已选 {selectedCount} / {rows.length} 条 · 更新现有设定需要逐条勾选
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const selectAll = selectedCount !== rows.length
                    setRows((previous) => previous.map((row) => ({ ...row, selected: selectAll })))
                  }}
                  disabled={writing || rows.length === 0}
                  className={GHOST_BUTTON}
                >
                  {selectedCount === rows.length ? '取消全选' : '全选'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRows([])
                    setReviewError(null)
                    setMode('write')
                  }}
                  disabled={writing}
                  className={GHOST_BUTTON}
                >
                  <X className="h-4 w-4" />
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void writeRows()}
                  disabled={writing || selectedCount === 0}
                  className={PRIMARY_ACTION}
                >
                  {writing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                  {writing ? '写入中…' : `写入 ${selectedCount} 条`}
                </button>
              </div>
            </footer>
          </div>
        ) : null}

        {mode === 'library' ? (
          <div className="h-full overflow-y-auto px-8 py-6">
            <div className="mx-auto max-w-[1080px]">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFilter('all')}
                  className={`rounded-md border px-2.5 py-1 text-[12px] ${
                    filter === 'all'
                      ? 'border-ink text-ink'
                      : 'border-border text-muted hover:bg-hover hover:text-ink'
                  }`}
                >
                  全部 {items.length}
                </button>
                {SETTING_TYPE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setFilter(option.value)}
                    className={`rounded-md border px-2.5 py-1 text-[12px] ${
                      filter === option.value
                        ? 'border-ink text-ink'
                        : 'border-border text-muted hover:bg-hover hover:text-ink'
                    }`}
                  >
                    {option.label} {typeCounts[option.value] ?? 0}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={beginCreate}
                  className={`ml-auto ${GHOST_BUTTON}`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建设定
                </button>
              </div>

              {error ? <p className="mt-3 text-[12px] text-error">{error}</p> : null}
              {mutationError ? <p className="mt-3 text-[12px] text-error">{mutationError}</p> : null}

              {creating ? (
                <article className="mt-4 rounded-lg border border-info bg-panel p-4">
                  <h3 className="text-[13px] text-ink">新建设定</h3>
                  <div className="mt-3">
                    <SettingFields value={newValue} onChange={setNewValue} contentRows={4} />
                  </div>
                  <div className="mt-3 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setCreating(false)
                        clearMutationError()
                      }}
                      className={GHOST_BUTTON}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void saveNew()}
                      disabled={!newValue.name.trim()}
                      className={PRIMARY_ACTION}
                    >
                      创建
                    </button>
                  </div>
                </article>
              ) : null}

              {loading && items.length === 0 ? (
                <p className="px-2 py-8 text-[13px] text-muted">加载中…</p>
              ) : null}

              {!loading && items.length === 0 && !creating ? (
                <EmptyState
                  title="设定库还是空的。"
                  hint="先去自由书写里把想到的规则写下来，再由 AI 整理归位；也可以直接新建一条。"
                />
              ) : null}

              {visibleItems.length > 0 ? (
                <div className="mt-4 grid gap-4 lg:grid-cols-2">
                  {visibleItems.map((item) => (
                    <article key={item.id} className="rounded-lg border border-border bg-panel p-4">
                      {editingId === item.id && editingValue ? (
                        <>
                          <h3 className="text-[13px] text-ink">编辑设定</h3>
                          <div className="mt-3">
                            <SettingFields value={editingValue} onChange={setEditingValue} contentRows={5} />
                          </div>
                          <div className="mt-3 flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(null)
                                setEditingValue(null)
                                clearMutationError()
                              }}
                              className={GHOST_BUTTON}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => void saveEdit()}
                              disabled={!editingValue.name.trim()}
                              className={PRIMARY_ACTION}
                            >
                              保存
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex items-baseline justify-between gap-2">
                            <h3 className="font-serif text-[17px] text-ink">{item.name}</h3>
                            <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted">
                              {settingTypeLabel(item.type)}
                            </span>
                          </div>

                          {item.keys.length > 0 ? (
                            <ul className="mt-2 flex flex-wrap gap-1">
                              {item.keys.map((key) => (
                                <li
                                  key={key}
                                  className="rounded bg-hover px-1.5 py-0.5 text-[11px] text-muted"
                                >
                                  #{key}
                                </li>
                              ))}
                            </ul>
                          ) : null}

                          <p className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-muted">
                            {item.content || '（暂无内容）'}
                          </p>

                          <div className="mt-3 flex items-center justify-end gap-1">
                            <button type="button" onClick={() => beginEdit(item)} className={GHOST_BUTTON}>
                              <Pencil className="h-3.5 w-3.5" />
                              编辑
                            </button>
                            {confirmingDeleteId === item.id ? (
                              <button
                                type="button"
                                onClick={() => void deleteItem(item.id)}
                                className={DANGER_BUTTON}
                              >
                                确认删除
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmingDeleteId(item.id)}
                                className={DANGER_BUTTON}
                              >
                                <Trash2 className="mr-1 inline h-3.5 w-3.5" />
                                删除
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </article>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {toast ? (
        <div
          role="status"
          className="pointer-events-none absolute bottom-6 left-1/2 -translate-x-1/2 rounded-md border border-border bg-panel px-4 py-2 text-[13px] text-ink shadow-panel"
        >
          {toast}
        </div>
      ) : null}
    </div>
  )
}
