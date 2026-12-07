/** 设定整理：分类选项、草稿归一化与现有设定匹配 */
import type { Setting, SettingDraft } from '../types/api'

export const SETTING_TYPE_OPTIONS = [
  { value: 'faction', label: '势力' },
  { value: 'location', label: '地点' },
  { value: 'item', label: '道具' },
  { value: 'system', label: '体系' },
  { value: 'other', label: '其他' },
] as const

export function settingTypeLabel(type: string): string {
  const matched = SETTING_TYPE_OPTIONS.find((item) => item.value === type)
  return matched ? matched.label : type || '其他'
}

/** 触发词用中英文逗号或顿号分隔 */
export function parseSettingKeys(text: string): string[] {
  return text
    .split(/[,，、]/)
    .map((key) => key.trim())
    .filter(Boolean)
}

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, '')
}

/** 去掉空名称与非法的重复条目，保证勾选列表稳定 */
export function normalizeSettingDrafts(drafts: SettingDraft[]): SettingDraft[] {
  const seen = new Set<string>()
  const items: SettingDraft[] = []
  for (const draft of drafts) {
    const name = draft.name.trim()
    if (!name) continue
    const dedupe = normalize(name)
    if (seen.has(dedupe)) continue
    seen.add(dedupe)
    const keys = [...new Set(draft.keys.map((key) => key.trim()).filter(Boolean))]
    items.push({ name, type: draft.type, keys, content: draft.content.trim() })
  }
  return items
}

/**
 * 按名称或触发词找出草稿对应的现有设定。
 * 只做同义词级别的匹配，命中后仍由作者勾选确认，不会自动覆盖。
 */
export function matchExistingSetting(
  draft: Pick<SettingDraft, 'name' | 'keys'>,
  settings: Setting[],
): Setting | null {
  const name = normalize(draft.name)
  if (name) {
    const exact = settings.find((setting) => normalize(setting.name) === name)
    if (exact) return exact
  }

  const tokens = new Set([draft.name, ...draft.keys].map(normalize).filter(Boolean))
  if (tokens.size === 0) return null
  return (
    settings.find((setting) =>
      [setting.name, ...setting.keys].some((value) => tokens.has(normalize(value))),
    ) ?? null
  )
}
