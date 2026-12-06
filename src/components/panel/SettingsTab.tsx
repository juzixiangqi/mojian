/** 设定 Tab：世界观设定的列表与新建 / 编辑 / 删除，改动只更新记忆、不触发分析 */
import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { PanelProps } from '../../plugins/types'
import { useSettingStore } from '../../store/useSettingStore'
import type { Setting, SettingInput } from '../../types/api'
import { EmptyState } from '../common/EmptyState'

const FIELD_CLASS =
  'mt-1 w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-info'
const LABEL_CLASS = 'block text-[12px] text-muted'
const PRIMARY_BUTTON =
  'rounded-md border border-ink px-3 py-1.5 text-[13px] text-ink hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50'
const GHOST_BUTTON =
  'flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink'
const DANGER_BUTTON = 'rounded-md px-2 py-1 text-[12px] text-error hover:bg-hover'

/** 后端 type 是固定枚举，前端给出中文名 */
const SETTING_TYPES: { value: string; label: string }[] = [
  { value: 'faction', label: '势力' },
  { value: 'location', label: '地点' },
  { value: 'item', label: '道具' },
  { value: 'system', label: '体系' },
  { value: 'other', label: '其他' },
]

function typeLabel(type: string): string {
  const matched = SETTING_TYPES.find((item) => item.value === type)
  return matched ? matched.label : type || '其他'
}

/** 触发词用中英文逗号或顿号分隔 */
function parseKeys(text: string): string[] {
  return text
    .split(/[,，、]/)
    .map((key) => key.trim())
    .filter(Boolean)
}

/** 新建与编辑共用一张表单；保存成功后由父组件收起 */
function SettingForm({
  bookId,
  setting,
  onDone,
}: {
  bookId: string
  setting: Setting | null
  onDone: () => void
}) {
  const create = useSettingStore((state) => state.create)
  const update = useSettingStore((state) => state.update)
  const mutationError = useSettingStore((state) => state.mutationError)
  const clearMutationError = useSettingStore((state) => state.clearMutationError)

  const [name, setName] = useState(setting?.name ?? '')
  const [type, setType] = useState(setting?.type ?? 'other')
  const [keys, setKeys] = useState(setting ? setting.keys.join('，') : '')
  const [content, setContent] = useState(setting?.content ?? '')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => () => clearMutationError(), [clearMutationError])

  const submit = async () => {
    if (!name.trim() || submitting) return
    const input: SettingInput = { name: name.trim(), type, keys: parseKeys(keys), content: content.trim() }
    setSubmitting(true)
    try {
      const ok = setting ? await update(setting.id, input) : await create(bookId, input)
      if (ok) onDone()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <button type="button" onClick={onDone} className={GHOST_BUTTON}>
          返回
        </button>
        <span className="ml-auto text-[12px] text-muted">{setting ? '编辑设定' : '新建设定'}</span>
      </div>

      {mutationError ? (
        <p className="shrink-0 border-b border-border bg-bg px-4 py-2 text-[12px] text-error">{mutationError}</p>
      ) : null}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <label className={LABEL_CLASS}>
          名称
          <input
            value={name}
            placeholder="例如：雾港"
            onChange={(event) => setName(event.target.value)}
            className={FIELD_CLASS}
          />
        </label>

        <label className={LABEL_CLASS}>
          类型
          <select value={type} onChange={(event) => setType(event.target.value)} className={FIELD_CLASS}>
            {SETTING_TYPES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        <label className={LABEL_CLASS}>
          触发词（逗号分隔）
          <input
            value={keys}
            placeholder="例如：雾月，潮汐，灯塔"
            onChange={(event) => setKeys(event.target.value)}
            className={FIELD_CLASS}
          />
        </label>

        <label className={LABEL_CLASS}>
          内容
          <textarea
            value={content}
            rows={6}
            placeholder="把这个设定的规则写清楚，我会按它来理解故事。"
            onChange={(event) => setContent(event.target.value)}
            className={`${FIELD_CLASS} font-serif leading-relaxed`}
          />
        </label>

        <button
          type="button"
          onClick={() => void submit()}
          disabled={submitting || !name.trim()}
          className={PRIMARY_BUTTON}
        >
          {setting ? '保存' : '创建'}
        </button>
      </div>
    </div>
  )
}

export function SettingsTab({ bookId }: PanelProps) {
  const items = useSettingStore((state) => state.items)
  const loading = useSettingStore((state) => state.loading)
  const error = useSettingStore((state) => state.error)
  const mutationError = useSettingStore((state) => state.mutationError)
  const load = useSettingStore((state) => state.load)
  const remove = useSettingStore((state) => state.remove)
  const clearMutationError = useSettingStore((state) => state.clearMutationError)

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Setting | null>(null)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)

  const requestedRef = useRef<string | null>(null)

  useEffect(() => {
    if (!bookId || requestedRef.current === bookId) return
    requestedRef.current = bookId
    void load(bookId)
  }, [bookId, load])

  /** 切换书籍时收起表单，避免把 A 书的草稿提交到 B 书 */
  useEffect(() => {
    setFormOpen(false)
    setEditing(null)
    setConfirmingId(null)
    clearMutationError()
  }, [bookId, clearMutationError])

  const openCreate = () => {
    clearMutationError()
    setEditing(null)
    setFormOpen(true)
  }

  const openEdit = (setting: Setting) => {
    clearMutationError()
    setConfirmingId(null)
    setEditing(setting)
    setFormOpen(true)
  }

  if (formOpen && bookId) {
    return (
      <SettingForm
        bookId={bookId}
        setting={editing}
        onDone={() => {
          setFormOpen(false)
          setEditing(null)
        }}
      />
    )
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center justify-between px-4 pt-3 pb-1">
        <h2 className="text-[12px] text-muted">{items.length > 0 ? `共 ${items.length} 条设定` : '设定'}</h2>
        <button type="button" onClick={openCreate} disabled={!bookId} className={GHOST_BUTTON}>
          <Plus className="h-3.5 w-3.5" />
          新建设定
        </button>
      </header>

      {error ? <p className="px-4 pt-2 text-[12px] text-error">{error}</p> : null}
      {mutationError ? <p className="px-4 pt-2 text-[12px] text-error">{mutationError}</p> : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
        {loading && items.length === 0 ? <p className="px-2 py-6 text-[13px] text-muted">加载中…</p> : null}

        {!loading && items.length === 0 ? (
          <EmptyState
            title="还没有记录设定。"
            hint="把地点、势力、道具、体系的规则记在这里，我修正记忆后会按新设定理解故事。"
          />
        ) : null}

        <ul className="space-y-2">
          {items.map((item) => (
            <li key={item.id} className="rounded-md border border-border bg-bg p-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-serif text-[16px] text-ink">{item.name}</span>
                <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted">
                  {typeLabel(item.type)}
                </span>
              </div>

              {item.keys.length > 0 ? (
                <ul className="mt-2 flex flex-wrap gap-1">
                  {item.keys.map((key) => (
                    <li key={key} className="rounded bg-hover px-1.5 py-0.5 text-[11px] text-muted">
                      #{key}
                    </li>
                  ))}
                </ul>
              ) : null}

              {item.content ? (
                <p className="mt-2 line-clamp-3 text-[13px] leading-relaxed text-muted">{item.content}</p>
              ) : null}

              <div className="mt-2 flex items-center justify-end gap-1">
                <button type="button" onClick={() => openEdit(item)} className={GHOST_BUTTON}>
                  编辑
                </button>
                {confirmingId === item.id ? (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingId(null)
                      void remove(item.id)
                    }}
                    className={DANGER_BUTTON}
                  >
                    确认删除
                  </button>
                ) : (
                  <button type="button" onClick={() => setConfirmingId(item.id)} className={DANGER_BUTTON}>
                    删除
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
