import { describe, expect, it } from 'vitest'
import type { Setting, SettingDraft } from '../types/api'
import {
  matchExistingSetting,
  normalizeSettingDrafts,
  parseSettingKeys,
  settingTypeLabel,
} from './settingsOrganize'

function setting(overrides: Partial<Setting>): Setting {
  return {
    id: 's-1',
    book_id: 'book-1',
    name: '雾港',
    type: 'location',
    keys: ['雾港'],
    content: '',
    ...overrides,
  }
}

describe('设定整理', () => {
  it('按名称匹配现有设定', () => {
    const existing = setting({})
    expect(matchExistingSetting({ name: ' 雾港 ', keys: [] }, [existing])).toBe(existing)
  })

  it('名称不同但触发词命中时视为同一条设定', () => {
    const existing = setting({ name: '雾港城', keys: ['雾港', '港口'] })
    expect(matchExistingSetting({ name: '雾港', keys: [] }, [existing])).toBe(existing)
  })

  it('没有交集时返回 null，交给作者新建', () => {
    expect(matchExistingSetting({ name: '潮汐会', keys: ['潮汐'] }, [setting({})])).toBeNull()
  })

  it('归一化草稿：去空、去重、清理触发词', () => {
    const drafts: SettingDraft[] = [
      { name: ' 雾港 ', type: 'location', keys: [' 雾港 ', '雾港', ''], content: ' 终年有雾。 ' },
      { name: '雾港', type: 'location', keys: [], content: '重复' },
      { name: '   ', type: 'other', keys: [], content: '' },
    ]
    expect(normalizeSettingDrafts(drafts)).toEqual([
      { name: '雾港', type: 'location', keys: ['雾港'], content: '终年有雾。' },
    ])
  })

  it('触发词解析与类型中文名', () => {
    expect(parseSettingKeys('雾港，潮汐、灯塔,信标')).toEqual(['雾港', '潮汐', '灯塔', '信标'])
    expect(settingTypeLabel('location')).toBe('地点')
    expect(settingTypeLabel('custom')).toBe('custom')
  })
})
