import { describe, expect, it } from 'vitest'
import type { BackendBook, BackendChapter, BackendCharacter, BackendFact, BackendIssue, BackendJob, BackendQuery, BackendRelation, BackendSetting, BackendTimelineGroup, BackendForeshadow } from './adapters'
import {
  asId,
  mapBook,
  mapChapter,
  mapCharacter,
  mapFact,
  mapForeshadowing,
  mapIssue,
  mapJob,
  mapQuery,
  mapRelation,
  mapSetting,
  mapTimeline,
  toForeshadowingBody,
} from './adapters'

const book: BackendBook = { id: 7, title: '雾港来信', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' }
const chapter: BackendChapter = { id: 3, book_id: 7, title: '第一章', sort_order: 1, word_count: 12, updated_at: 'v1' }
const issue: BackendIssue = {
  id: 11,
  chapter_id: 3,
  type: 'fact_conflict',
  severity: 'error',
  start_offset: 2,
  end_offset: 6,
  excerpt: '右肩的旧伤',
  message: '与事实矛盾',
  evidence: [{ chapter_id: 3, quote: '右肩的旧伤', note: '原文' }],
  status: 'open',
}
const fact: BackendFact = {
  id: 14,
  subject_id: 1,
  attribute: '伤势',
  value: '左肩有旧伤',
  valid_from_chapter: 1,
  valid_to_chapter: null,
  source_chapter_id: null,
}
const character: BackendCharacter = {
  id: 1,
  book_id: 7,
  name: '沈砚',
  aliases: ['档案员'],
  description: '灯塔档案员',
  facts: [fact],
  relations: [],
  appearances: [{ chapter_id: 3, title: '第一章', sort_order: 1 }],
}
const relation: BackendRelation = {
  id: 5,
  book_id: 7,
  from_character_id: 1,
  to_character_id: 2,
  from_name: '沈砚',
  to_name: '陆知微',
  label: '互相试探',
}
const setting: BackendSetting = { id: 2, book_id: 7, name: '雾港', type: 'location', keys: [], content: '终年被雾笼罩' }
const foreshadow: BackendForeshadow = {
  id: 9,
  book_id: 7,
  title: '铜钥匙',
  description: '',
  planted_chapter_id: 3,
  planted_excerpt: '铜钥匙',
  expected_payoff: '打开档案室',
  progress_notes: '',
  status: 'planted',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
}
const timelineGroups: BackendTimelineGroup[] = [
  {
    chapter_id: 3,
    chapter_title: '第一章',
    sort_order: 1,
    events: [
      { id: 21, chapter_id: 3, story_time_label: '雾月十六日', description: '潮水退去', sort_key: 2, issue_id: 11 },
      { id: 22, chapter_id: 3, story_time_label: '当夜', description: '灯塔停电', sort_key: 1 },
    ],
  },
]
const query: BackendQuery = {
  answer: '原文提到潮汐表',
  citations: [{ chapter_id: 3, start_offset: 0, end_offset: 4, excerpt: '潮汐表' }],
}

describe('asId', () => {
  it('数字 id 转字符串，空值统一成空串', () => {
    expect(asId(12)).toBe('12')
    expect(asId('12')).toBe('12')
    expect(asId(null)).toBe('')
    expect(asId(undefined)).toBe('')
  })
})

describe('书籍与章节映射', () => {
  it('Book 与 ChapterSummary 字段一一对应', () => {
    expect(mapBook(book)).toEqual({
      id: '7',
      title: '雾港来信',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-02T00:00:00Z',
    })
  })

  it('章节没有 content 时补空串', () => {
    expect(mapChapter(chapter)).toEqual({
      id: '3',
      book_id: '7',
      title: '第一章',
      sort_order: 1,
      word_count: 12,
      updated_at: 'v1',
      content: '',
    })
  })
})

describe('issue 映射', () => {
  it('severity 从 error/warning/info 转成 高/中/低，证据字段 quote 转 excerpt', () => {
    const mapped = mapIssue(issue)
    expect(mapped.severity).toBe('high')
    expect(mapped.evidence).toEqual([{ chapter_id: '3', excerpt: '右肩的旧伤', note: '原文' }])
    expect(mapIssue({ ...issue, severity: 'warning' }).severity).toBe('medium')
    expect(mapIssue({ ...issue, severity: 'info' }).severity).toBe('low')
    expect(mapIssue({ ...issue, severity: 'unknown' }).severity).toBe('low')
    expect(mapIssue({ ...issue, evidence: null }).evidence).toEqual([])
  })
})

describe('job 映射', () => {
  it('queued/pending 归为 pending，其余保持', () => {
    const base: BackendJob = { id: 1, status: 'running', progress: 40 }
    expect(mapJob({ ...base, status: 'queued' }).status).toBe('pending')
    expect(mapJob({ ...base, status: 'pending' }).status).toBe('pending')
    expect(mapJob({ ...base, status: 'done' }).status).toBe('done')
    expect(mapJob({ ...base, status: 'error' }).status).toBe('error')
    expect(mapJob({ ...base, status: 'weird' }).status).toBe('pending')
  })
})

describe('人物、事实与关系映射', () => {
  it('fact 的 subject_id 转 character_id，空来源章节转空串', () => {
    expect(mapFact(fact)).toEqual({
      id: '14',
      character_id: '1',
      attribute: '伤势',
      value: '左肩有旧伤',
      valid_from_chapter: 1,
      valid_to_chapter: null,
      source_chapter_id: '',
    })
  })

  it('relation 的可选字段有稳定兜底', () => {
    expect(mapRelation(relation)).toEqual({
      id: '5',
      book_id: '7',
      from_character_id: '1',
      from_name: '沈砚',
      to_character_id: '2',
      to_name: '陆知微',
      label: '互相试探',
      description: '',
      valid_from_chapter: 0,
      source_chapter_id: '',
      source_excerpt: '',
    })
  })

  it('人物详情把 facts / relations / appearances 全部映射', () => {
    const mapped = mapCharacter({ ...character, relations: [relation] })
    expect(mapped.facts).toHaveLength(1)
    expect(mapped.relations).toHaveLength(1)
    expect(mapped.appearance_chapter_ids).toEqual(['3'])
    expect(mapped.role).toBe('')
  })
})

describe('设定与伏笔映射', () => {
  it('设定 keys 为空时给空数组', () => {
    expect(mapSetting(setting)).toEqual({ id: '2', book_id: '7', name: '雾港', type: 'location', keys: [], content: '终年被雾笼罩' })
    expect(mapSetting({ ...setting, keys: null as unknown as string[] }).keys).toEqual([])
  })

  it('伏笔状态双向映射，后端字段名差异收敛在适配层', () => {
    const mapped = mapForeshadowing(foreshadow)
    expect(mapped.status).toBe('open')
    expect(mapped.planned_payoff).toBe('打开档案室')
    expect(mapped.related_clues).toEqual([])
    expect(mapForeshadowing({ ...foreshadow, status: 'advancing' }).status).toBe('in_progress')
    expect(mapForeshadowing({ ...foreshadow, status: 'paid_off' }).status).toBe('resolved')
    expect(mapForeshadowing({ ...foreshadow, status: 'abandoned' }).status).toBe('forgotten')
    expect(mapForeshadowing({ ...foreshadow, status: 'unknown' }).status).toBe('open')

    expect(
      toForeshadowingBody({ title: '铜钥匙', status: 'resolved', planned_payoff: '开锁', planted_chapter_id: '3' }),
    ).toEqual({ title: '铜钥匙', expected_payoff: '开锁', status: 'paid_off', planted_chapter_id: 3 })
    expect(toForeshadowingBody({ status: 'open', planted_chapter_id: '' })).toEqual({
      status: 'planted',
      planted_chapter_id: null,
    })
  })
})

describe('时间线映射', () => {
  it('按章分组摊平，issue_id 统一成 string | null', () => {
    const events = mapTimeline(timelineGroups)
    expect(events).toHaveLength(2)
    expect(events[0]).toEqual({
      id: '21',
      book_id: '',
      chapter_id: '3',
      title: '',
      description: '潮水退去',
      story_time: '雾月十六日',
      order: 2,
      issue_id: '11',
      evidence_quote: undefined,
    })
    expect(events[1].issue_id).toBeNull()
  })
})

describe('问答映射', () => {
  it('citations 的 chapter_id 转字符串', () => {
    expect(mapQuery(query)).toEqual({
      answer: '原文提到潮汐表',
      citations: [{ chapter_id: '3', start_offset: 0, end_offset: 4, excerpt: '潮汐表' }],
    })
    expect(mapQuery({ answer: '找不到', citations: [] }).citations).toEqual([])
  })
})
