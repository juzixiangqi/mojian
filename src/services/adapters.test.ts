import { describe, expect, it } from 'vitest'
import type { BackendAnalysisCandidates, BackendBatchAnalyzeJob, BackendBook, BackendChapter, BackendChapterDigest, BackendCharacter, BackendCheckupReport, BackendFact, BackendIssue, BackendJob, BackendQuery, BackendRelation, BackendResource, BackendSetting, BackendSnapshot, BackendTimelineGroup, BackendForeshadow } from './adapters'
import {
  asId,
  mapAnalysisCandidates,
  mapBatchAnalyzeJob,
  mapBook,
  mapChapterDigest,
  mapCheckupReport,
  mapChapter,
  mapCharacter,
  mapFact,
  mapForeshadowing,
  mapIssue,
  mapImportPreview,
  mapImportResult,
  mapJob,
  mapQuery,
  mapRelation,
  mapResource,
  mapSetting,
  mapSnapshot,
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
  const base: BackendJob = {
    id: 1,
    status: 'running',
    progress: {
      total: 3,
      completed: 1,
      failed: 0,
      current_chapter_id: 4,
      current_chapter_title: '第二章',
      issues_found: 2,
    },
  }

  it('queued/pending 归为 pending，canceled 单独保留', () => {
    expect(mapJob({ ...base, status: 'queued' }).status).toBe('pending')
    expect(mapJob({ ...base, status: 'pending' }).status).toBe('pending')
    expect(mapJob({ ...base, status: 'done' }).status).toBe('done')
    expect(mapJob({ ...base, status: 'error' }).status).toBe('error')
    expect(mapJob({ ...base, status: 'canceled' }).status).toBe('canceled')
    expect(mapJob({ ...base, status: 'weird' }).status).toBe('pending')
  })

  it('progress 对象映射：章节 id 转字符串，缺失按 0 / null 兜底', () => {
    expect(mapJob(base).progress).toEqual({
      total: 3,
      completed: 1,
      failed: 0,
      current_chapter_id: '4',
      current_chapter_title: '第二章',
      issues_found: 2,
    })
    expect(mapJob({ ...base, progress: null }).progress).toEqual({
      total: 0,
      completed: 0,
      failed: 0,
      current_chapter_id: null,
      current_chapter_title: null,
      issues_found: 0,
    })
  })

  it('批量 result 映射失败章节与耗时', () => {
    const job = mapJob({
      ...base,
      status: 'done',
      result: {
        total: 2,
        completed: 1,
        failed: 1,
        issues_found: 3,
        failures: [{ chapter_id: 4, title: '第二章', error: '模型超时' }],
        elapsed_seconds: 12.5,
      },
    })
    expect(job.result).toEqual({
      total: 2,
      completed: 1,
      failed: 1,
      issues_found: 3,
      failures: [{ chapter_id: '4', title: '第二章', error: '模型超时' }],
      elapsed_seconds: 12.5,
    })
  })

  it('单章任务的结果不按批量汇总解析', () => {
    const single = mapJob({ ...base, status: 'done', result: { issues_created: 4 } })
    expect(single.result).toBeNull()
  })
})

describe('全书体检映射', () => {
  it('候选章节 id 转字符串，空分析时间转 null', () => {
    const raw: BackendAnalysisCandidates = {
      total: 2,
      candidates: 1,
      chapters: [
        { id: 4, title: '第一章', sort_order: 1, word_count: 300, analyzed_at: null, content_changed: true },
        { id: 5, title: '第二章', sort_order: 2, word_count: 200, analyzed_at: '2026-01-01T00:00:00Z', content_changed: false },
      ],
    }
    expect(mapAnalysisCandidates(raw)).toEqual({
      total: 2,
      candidates: 1,
      chapters: [
        { id: '4', title: '第一章', sort_order: 1, word_count: 300, analyzed_at: null, content_changed: true },
        { id: '5', title: '第二章', sort_order: 2, word_count: 200, analyzed_at: '2026-01-01T00:00:00Z', content_changed: false },
      ],
    })
  })

  it('候选数缺失时按 content_changed 统计', () => {
    const mapped = mapAnalysisCandidates({
      total: 2,
      chapters: [
        { id: 4, title: 'A', sort_order: 1, word_count: 1, analyzed_at: null, content_changed: true },
        { id: 5, title: 'B', sort_order: 2, word_count: 1, analyzed_at: '2026-01-01', content_changed: false },
      ],
    } as unknown as BackendAnalysisCandidates)
    expect(mapped.candidates).toBe(1)
  })

  it('批量任务的 job_id 转字符串', () => {
    const raw: BackendBatchAnalyzeJob = { job_id: 17, total: 3, skipped: 1 }
    expect(mapBatchAnalyzeJob(raw)).toEqual({ job_id: '17', total: 3, skipped: 1 })
  })
})

describe('体检报告映射', () => {
  it('id 转字符串、严重度归一、稀疏类型丢 0 值、top_issues 保持后端顺序', () => {
    const raw: BackendCheckupReport = {
      book_id: 1,
      generated_at: '2026-12-07T10:00:00Z',
      summary: {
        total_chapters: 2,
        analyzed: 1,
        stale: 1,
        unanalyzed: 0,
        open_issues: 3,
        by_severity: { error: 1, warning: 1, info: 1 },
        by_type: { fact_conflict: 2, logic: 1, empty_type: 0 },
      },
      chapters: [
        {
          chapter_id: 4,
          title: '第一章',
          sort_order: 1,
          word_count: 300,
          analysis_status: 'stale',
          analyzed_at: '2026-12-01T00:00:00Z',
          open_issues: 2,
          by_severity: { error: 1, warning: 1 },
          by_type: { fact_conflict: 1, logic: 1 },
          summary: '第一章摘要',
          summary_stale: true,
          top_issues: [
            { id: 9, type: 'fact_conflict', severity: 'error', message: '左肩/右肩', excerpt: '右肩', start_offset: 12, end_offset: 14, status: 'open' },
            { id: 8, type: 'logic', severity: 'warning', message: '', excerpt: '', start_offset: 0, end_offset: 0, status: 'open' },
          ],
        },
        {
          chapter_id: 5,
          title: '第二章',
          sort_order: 2,
          word_count: 200,
          analysis_status: 'analyzed',
          analyzed_at: '2026-12-02T00:00:00Z',
          open_issues: 1,
          by_severity: { info: 1 },
          by_type: { logic: 1 },
          top_issues: [],
        },
      ],
      top_issues: [
        { id: 9, type: 'fact_conflict', severity: 'error', message: '左肩/右肩', excerpt: '右肩', start_offset: 12, end_offset: 14, status: 'open', chapter_id: 4, chapter_title: '第一章' },
        { id: 7, type: 'logic', severity: 'info', message: '', excerpt: '', start_offset: 0, end_offset: 0, status: 'open', chapter_id: 5, chapter_title: '第二章' },
      ],
    }

    const mapped = mapCheckupReport(raw)
    expect(mapped.book_id).toBe('1')
    expect(mapped.summary.by_severity).toEqual({ high: 1, medium: 1, low: 1 })
    expect(mapped.summary.by_type).toEqual({ fact_conflict: 2, logic: 1 })
    expect(mapped.chapters[0].chapter_id).toBe('4')
    expect(mapped.chapters[0].analysis_status).toBe('stale')
    expect(mapped.chapters[0].by_severity).toEqual({ high: 1, medium: 1, low: 0 })
    expect(mapped.chapters[0].summary).toBe('第一章摘要')
    expect(mapped.chapters[0].summary_stale).toBe(true)
    expect(mapped.chapters[0].top_issues.map((issue) => issue.id)).toEqual(['9', '8'])
    expect(mapped.chapters[0].top_issues[0].chapter_id).toBeUndefined()
    expect(mapped.chapters[1].analysis_status).toBe('analyzed')
    expect(mapped.chapters[1].summary).toBeNull()
    expect(mapped.chapters[1].summary_stale).toBe(false)
    expect(mapped.top_issues.map((issue) => issue.id)).toEqual(['9', '7'])
    expect(mapped.top_issues[1].chapter_id).toBe('5')
    expect(mapped.top_issues[0].severity).toBe('high')
  })

  it('空报告兜底为 0 与空数组', () => {
    const mapped = mapCheckupReport({
      book_id: 1,
      generated_at: '',
      summary: {
        total_chapters: 0,
        analyzed: 0,
        stale: 0,
        unanalyzed: 0,
        open_issues: 0,
        by_severity: {},
        by_type: {},
      },
      chapters: [],
      top_issues: [],
    })
    expect(mapped.summary.by_severity).toEqual({ high: 0, medium: 0, low: 0 })
    expect(mapped.chapters).toEqual([])
    expect(mapped.top_issues).toEqual([])
  })
})

describe('章节摘要映射', () => {
  it('id 转字符串并保留关键事件、人物变化、未收线索', () => {
    const raw: BackendChapterDigest = {
      chapter_id: 1,
      book_id: 2,
      summary: '本章摘要',
      key_events: ['潮水早退', '陆知微到访'],
      characters: [{ name: '沈砚', change: '被询问去向' }],
      open_threads: ['停电原因'],
      generated_at: '2026-12-06T16:52:22Z',
      stale: true,
    }

    expect(mapChapterDigest(raw)).toEqual({
      chapter_id: '1',
      book_id: '2',
      summary: '本章摘要',
      key_events: ['潮水早退', '陆知微到访'],
      characters: [{ name: '沈砚', change: '被询问去向' }],
      open_threads: ['停电原因'],
      generated_at: '2026-12-06T16:52:22Z',
      stale: true,
    })
  })

  it('缺失数组兜底为空，stale 缺省 false', () => {
    const mapped = mapChapterDigest({
      chapter_id: 1,
      book_id: 2,
      summary: '',
      generated_at: '',
      key_events: undefined,
      characters: undefined,
      open_threads: undefined,
      stale: undefined,
    } as unknown as BackendChapterDigest)
    expect(mapped.key_events).toEqual([])
    expect(mapped.characters).toEqual([])
    expect(mapped.open_threads).toEqual([])
    expect(mapped.stale).toBe(false)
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

const resource: BackendResource = {
  holder_type: 'character',
  holder_id: 1,
  holder_name: '沈砚',
  item: '银元',
  unit: '枚',
  balance: -3,
  latest_chapter_id: 2,
  latest_chapter_title: '第二章 旧灯塔',
  latest_chapter_sort_order: 2,
  latest_evidence: '录音里只有潮声',
  flows: [
    {
      id: 31,
      chapter_id: 1,
      chapter_title: '第一章 潮汐表',
      chapter_sort_order: 1,
      delta: -5,
      unit: '枚',
      reason: '买下旧船票',
      evidence_quote: '钥匙磨得发亮',
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 32,
      chapter_id: 2,
      chapter_title: '第二章 旧灯塔',
      chapter_sort_order: 2,
      delta: 2,
      unit: '枚',
      reason: '修好录音笔',
      evidence_quote: '录音里只有潮声',
      created_at: '2026-01-02T00:00:00Z',
    },
  ],
}

const snapshot: BackendSnapshot = {
  book_id: 7,
  chapter_id: 3,
  chapter_sort_order: 1,
  generated_at: '2026-01-02T00:00:00Z',
  characters: [
    {
      id: 1,
      name: '沈砚',
      aliases: ['档案员'],
      description: '灯塔档案员',
      facts: [
        {
          id: 14,
          attribute: '伤势',
          value: '左肩有旧伤',
          valid_from_chapter: 1,
          valid_to_chapter: null,
          source_chapter_id: 1,
          source_excerpt: '换左肩的绷带',
        },
      ],
    },
  ],
  relations: [relation],
  resources: [resource],
  foreshadowings: [
    { id: 9, title: '铜钥匙', description: '', status: 'advancing', expected_payoff: '打开档案室', planted_chapter_id: 3 },
  ],
  issues: { total: 2, by_type: { resource: 1, logic: 1 }, by_severity: { error: 1, warning: 1 } },
}

describe('资源账本映射', () => {
  it('id 转字符串，余额与流水原样保留', () => {
    const mapped = mapResource(resource)
    expect(mapped).toEqual({
      holder_type: 'character',
      holder_id: '1',
      holder_name: '沈砚',
      item: '银元',
      unit: '枚',
      balance: -3,
      latest_chapter_id: '2',
      latest_chapter_title: '第二章 旧灯塔',
      latest_chapter_sort_order: 2,
      latest_evidence: '录音里只有潮声',
      flows: [
        {
          id: '31',
          chapter_id: '1',
          chapter_title: '第一章 潮汐表',
          chapter_sort_order: 1,
          delta: -5,
          unit: '枚',
          reason: '买下旧船票',
          evidence_quote: '钥匙磨得发亮',
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: '32',
          chapter_id: '2',
          chapter_title: '第二章 旧灯塔',
          chapter_sort_order: 2,
          delta: 2,
          unit: '枚',
          reason: '修好录音笔',
          evidence_quote: '录音里只有潮声',
          created_at: '2026-01-02T00:00:00Z',
        },
      ],
    })
  })

  it('缺失的最近章节与流水字段有兜底', () => {
    const mapped = mapResource({
      ...resource,
      holder_name: '',
      unit: '',
      latest_chapter_id: null,
      latest_chapter_title: '',
      latest_chapter_sort_order: null,
      latest_evidence: '',
      flows: [],
    })
    expect(mapped.holder_name).toBe('未知')
    expect(mapped.latest_chapter_id).toBe('')
    expect(mapped.latest_chapter_sort_order).toBe(0)
    expect(mapped.flows).toEqual([])
    // 后端只会给 character | setting，异常值按人物处理
    expect(mapResource({ ...resource, holder_type: 'other' }).holder_type).toBe('character')
    expect(mapResource({ ...resource, holder_type: 'setting' }).holder_type).toBe('setting')
  })
})

describe('章节快照映射', () => {
  it('source 区分快照与即时计算，缺省按快照处理', () => {
    expect(mapSnapshot(snapshot).source).toBe('snapshot')
    expect(mapSnapshot({ ...snapshot, source: 'snapshot' }).source).toBe('snapshot')
    expect(mapSnapshot({ ...snapshot, source: 'computed' }).source).toBe('computed')
  })

  it('人物事实、关系、资源、未回收伏笔与问题统计全部映射', () => {
    const mapped = mapSnapshot(snapshot)
    expect(mapped.book_id).toBe('7')
    expect(mapped.chapter_id).toBe('3')
    expect(mapped.characters[0].facts[0]).toEqual({
      id: '14',
      attribute: '伤势',
      value: '左肩有旧伤',
      valid_from_chapter: 1,
      valid_to_chapter: null,
      source_chapter_id: '1',
      source_excerpt: '换左肩的绷带',
    })
    expect(mapped.relations.map((item) => item.id)).toEqual(['5'])
    expect(mapped.resources[0].balance).toBe(-3)
    expect(mapped.foreshadowings[0].status).toBe('in_progress')
    expect(mapped.foreshadowings[0].planned_payoff).toBe('打开档案室')
    expect(mapped.issues).toEqual({
      total: 2,
      by_type: { resource: 1, logic: 1 },
      by_severity: { error: 1, warning: 1 },
    })
  })

  it('数组与统计缺失时给空值，不抛错', () => {
    const mapped = mapSnapshot({
      ...snapshot,
      characters: [{ id: 1, name: '沈砚', aliases: [], description: '' }],
      relations: [],
      resources: [],
      foreshadowings: [],
      issues: undefined as unknown as BackendSnapshot['issues'],
    })
    expect(mapped.characters[0].facts).toEqual([])
    expect(mapped.resources).toEqual([])
    expect(mapped.foreshadowings).toEqual([])
    expect(mapped.issues).toEqual({ total: 0, by_type: {}, by_severity: {} })
  })
})

describe('TXT 导入映射', () => {
  it('预览保留编码/回退标记/字数与章节列表', () => {
    const mapped = mapImportPreview({
      encoding: 'gb18030',
      encoding_fallback: true,
      total_chars: 1200,
      suggested_title: '潮汐表',
      chapters: [{ index: 1, title: '第一章', char_count: 600, preview: '潮水退去' }],
      warnings: ['编码识别置信度偏低'],
    })
    expect(mapped).toEqual({
      encoding: 'gb18030',
      encoding_fallback: true,
      total_chars: 1200,
      suggested_title: '潮汐表',
      chapters: [{ index: 1, title: '第一章', char_count: 600, preview: '潮水退去' }],
      warnings: ['编码识别置信度偏低'],
    })
  })

  it('预览缺字段时兜底为空数组/零值', () => {
    const mapped = mapImportPreview({
      encoding: '',
      encoding_fallback: false,
      total_chars: 0,
      suggested_title: '',
      chapters: [],
      warnings: [],
    })
    expect(mapped.chapters).toEqual([])
    expect(mapped.warnings).toEqual([])
    expect(mapped.total_chars).toBe(0)
  })

  it('导入结果 book_id 转字符串，index_status 原样透传', () => {
    const mapped = mapImportResult({
      book_id: 21,
      chapters_created: 4,
      total_chars: 3200,
      index_status: 'fts_only',
      warnings: ['向量索引待补齐'],
    })
    expect(mapped.book_id).toBe('21')
    expect(mapped.chapters_created).toBe(4)
    expect(mapped.index_status).toBe('fts_only')
    expect(mapped.warnings).toEqual(['向量索引待补齐'])
  })
})
