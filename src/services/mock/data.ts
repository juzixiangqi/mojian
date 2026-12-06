/**
 * 第一阶段的 mock 数据集。
 * 形状严格遵循 types/api.ts；issue 的偏移量不写死，初始化时按摘录在正文中定位。
 */
import type {
  CharacterFact,
  CharacterRelation,
  ForeshadowStatus,
  IssueEvidence,
  IssueSeverity,
  IssueType,
  RelatedClue,
} from '../../types/api'

export const BOOK_ID = 'book-1'

export interface SeedChapter {
  id: string
  title: string
  sort_order: number
  content: string
}

export const SEED_CHAPTERS: SeedChapter[] = [
  {
    id: 'ch-1',
    title: '第一章 潮汐表',
    sort_order: 1,
    content: `雾月十六日，潮水退得比往年都早。

沈砚把最后一卷潮汐表摊在灯塔的值班桌上，纸页受潮发软，边缘卷起细小的毛边。他是这座灯塔的档案员，三个月前才从港务局调过来，右肩的旧伤一到阴雨天就发紧。

他抬起手，把挂在墙上的铜钥匙取下来。钥匙磨得发亮，齿痕却比寻常的深。

门被推开时，风先一步灌进来。陆知微站在门口，雨水顺着她的帽檐往下淌。她是港务局的调查员，随身带着一支旧录音笔。

「灯塔昨夜停了电。」她说，「值班的记录里写着，从二十一点到凌晨两点。」

沈砚没有抬头。潮水退去，潮水又来，潮水从不等人。他在潮汐表上圈出三个红色的日期。

「停电的时候，你在哪里？」陆知微问。

「在下面。」沈砚说，「老周可以作证，那晚他一直在码头修船。」

陆知微心想，这个人一定在隐瞒什么。她借着完全熄灭的灯光，读完了那封没有署名的信。

老周提到过第三条船。那条船从来没有出现在港务局的登记簿上。

信上的日期是雾月十七日，可今天明明是雾月十六日。`,
  },
  {
    id: 'ch-2',
    title: '第二章 旧灯塔',
    sort_order: 2,
    content: `第二天清晨，雾还没散。陆知微沿着螺旋铁梯往上走，脚步声在塔身里来回撞。

沈砚正在换左肩的绷带，桌上摊着昨夜的值班主任记录。

「你半年前就来了。」陆知微说，「档案室的钥匙一直是你保管。」

沈砚把铜钥匙按在记录本上，没有回答。

「第三条船，」他说，「老周说他见过两次。」

陆知微打开录音笔。录音里只有潮声，和一段很长的沉默。

塔顶的灯在白天也亮着，像一只不肯闭上的眼睛。`,
  },
  {
    id: 'ch-3',
    title: '第三章 无名信',
    sort_order: 3,
    content: `无名信是用铅笔写的，字迹很轻。

沈砚认得那个笔迹。二十年前，他的父亲在灯塔上失踪，从那以后，港务局再没有提过这个名字。

信里只有一句话：潮汐表上的红圈，不是潮汐。

陆知微把信折好，放进证物袋。

「你知道红圈的意思。」她说。

沈砚点头。从今天起，他知道了。`,
  },
]

export interface SeedIssue {
  id: string
  chapter_id: string
  type: IssueType
  severity: IssueSeverity
  excerpt: string
  message: string
  evidence: IssueEvidence[]
}

export const SEED_ISSUES: SeedIssue[] = [
  {
    id: 'issue-c1-shoulder',
    chapter_id: 'ch-1',
    type: 'fact_conflict',
    severity: 'high',
    excerpt: '右肩的旧伤一到阴雨天就发紧',
    message: '人物事实记录沈砚的旧伤在左肩（第二章换的是左肩绷带），此处写的是右肩。',
    evidence: [{ chapter_id: 'ch-2', excerpt: '沈砚正在换左肩的绷带' }],
  },
  {
    id: 'issue-c1-letter-date',
    chapter_id: 'ch-1',
    type: 'timeline',
    severity: 'high',
    excerpt: '信上的日期是雾月十七日，可今天明明是雾月十六日',
    message: '信件日期（雾月十七日）晚于本章当前时间（雾月十六日），时间线存在冲突。',
    evidence: [{ chapter_id: 'ch-1', excerpt: '雾月十六日，潮水退得比往年都早' }],
  },
  {
    id: 'issue-c1-transfer',
    chapter_id: 'ch-1',
    type: 'fact_conflict',
    severity: 'medium',
    excerpt: '三个月前才从港务局调过来',
    message: '人物事实记录沈砚半年前已调入灯塔，与「三个月前」不一致。',
    evidence: [{ chapter_id: 'ch-2', excerpt: '「你半年前就来了。」' }],
  },
  {
    id: 'issue-c1-light',
    chapter_id: 'ch-1',
    type: 'logic',
    severity: 'medium',
    excerpt: '她借着完全熄灭的灯光，读完了那封没有署名的信',
    message: '前文写灯塔停电、灯光完全熄灭，此处却能读信，缺少光源交代。',
    evidence: [{ chapter_id: 'ch-1', excerpt: '「灯塔昨夜停了电。」' }],
  },
  {
    id: 'issue-c1-pov',
    chapter_id: 'ch-1',
    type: 'pov',
    severity: 'medium',
    excerpt: '陆知微心想，这个人一定在隐瞒什么',
    message: '本章以沈砚视角展开，此处直接进入陆知微内心，视角越界。',
    evidence: [],
  },
  {
    id: 'issue-c1-key',
    chapter_id: 'ch-1',
    type: 'foreshadow_suggestion',
    severity: 'medium',
    excerpt: '钥匙磨得发亮，齿痕却比寻常的深',
    message: '铜钥匙的异常齿痕被特意强调，疑似伏笔。',
    evidence: [],
  },
  {
    id: 'issue-c1-tide',
    chapter_id: 'ch-1',
    type: 'repetition',
    severity: 'low',
    excerpt: '潮水退去，潮水又来，潮水从不等人',
    message: '「潮水」在相邻两句中连续出现三次，建议变换表达。',
    evidence: [],
  },
  {
    id: 'issue-c1-ship',
    chapter_id: 'ch-1',
    type: 'foreshadow_suggestion',
    severity: 'low',
    excerpt: '老周提到过第三条船',
    message: '登记簿上不存在的「第三条船」可能是待回收的线索。',
    evidence: [{ chapter_id: 'ch-1', excerpt: '那条船从来没有出现在港务局的登记簿上' }],
  },
  {
    id: 'issue-c2-lamp',
    chapter_id: 'ch-2',
    type: 'logic',
    severity: 'low',
    excerpt: '塔顶的灯在白天也亮着，像一只不肯闭上的眼睛',
    message: '第一章写灯塔停电至凌晨两点，此处未交代恢复供电的经过。',
    evidence: [{ chapter_id: 'ch-1', excerpt: '从二十一点到凌晨两点' }],
  },
  {
    id: 'issue-c2-tape',
    chapter_id: 'ch-2',
    type: 'foreshadow_suggestion',
    severity: 'medium',
    excerpt: '录音里只有潮声，和一段很长的沉默',
    message: '录音中反常的长时间沉默被单独点出，疑似伏笔。',
    evidence: [],
  },
  {
    id: 'issue-c3-circle',
    chapter_id: 'ch-3',
    type: 'logic',
    severity: 'medium',
    excerpt: '信里只有一句话：潮汐表上的红圈，不是潮汐。',
    message: '第一章中红圈由沈砚亲手圈出，此处却表现为他此前不知含义，缺少转折交代。',
    evidence: [{ chapter_id: 'ch-1', excerpt: '他在潮汐表上圈出三个红色的日期' }],
  },
  {
    id: 'issue-c3-father',
    chapter_id: 'ch-3',
    type: 'foreshadow_suggestion',
    severity: 'low',
    excerpt: '二十年前，他的父亲在灯塔上失踪',
    message: '父亲失踪的旧事被突然引入且未作解释，疑似长线伏笔。',
    evidence: [],
  },
]

export interface SeedCharacter {
  id: string
  name: string
  aliases: string[]
  role: string
  description: string
  appearance_chapter_ids: string[]
  facts: Omit<CharacterFact, 'character_id'>[]
}

export const SEED_CHARACTERS: SeedCharacter[] = [
  {
    id: 'char-shen',
    name: '沈砚',
    aliases: ['档案员'],
    role: '主角 · 灯塔档案员',
    description: '话少，守着灯塔的旧档案。父亲二十年前在灯塔失踪，港务局对此讳莫如深。',
    appearance_chapter_ids: ['ch-1', 'ch-2', 'ch-3'],
    facts: [
      {
        id: 'fact-shen-role',
        attribute: '身份',
        value: '灯塔档案员',
        valid_from_chapter: 1,
        valid_to_chapter: null,
        source_chapter_id: 'ch-1',
      },
      {
        id: 'fact-shen-shoulder',
        attribute: '旧伤',
        value: '左肩',
        valid_from_chapter: 1,
        valid_to_chapter: null,
        source_chapter_id: 'ch-2',
      },
      {
        id: 'fact-shen-transfer',
        attribute: '调入灯塔',
        value: '半年前',
        valid_from_chapter: 1,
        valid_to_chapter: null,
        source_chapter_id: 'ch-2',
      },
      {
        id: 'fact-shen-key',
        attribute: '持有物',
        value: '铜钥匙',
        valid_from_chapter: 2,
        valid_to_chapter: null,
        source_chapter_id: 'ch-2',
      },
      {
        id: 'fact-shen-circle',
        attribute: '认知',
        value: '知晓红圈的含义',
        valid_from_chapter: 3,
        valid_to_chapter: null,
        source_chapter_id: 'ch-3',
      },
    ],
  },
  {
    id: 'char-lu',
    name: '陆知微',
    aliases: [],
    role: '港务局调查员',
    description: '随身带着一支旧录音笔，习惯把每句话都录下来。起初认定沈砚有所隐瞒。',
    appearance_chapter_ids: ['ch-1', 'ch-2', 'ch-3'],
    facts: [
      {
        id: 'fact-lu-role',
        attribute: '身份',
        value: '港务局调查员',
        valid_from_chapter: 1,
        valid_to_chapter: null,
        source_chapter_id: 'ch-1',
      },
      {
        id: 'fact-lu-recorder',
        attribute: '随身物',
        value: '旧录音笔',
        valid_from_chapter: 1,
        valid_to_chapter: null,
        source_chapter_id: 'ch-1',
      },
      {
        id: 'fact-lu-judgement',
        attribute: '对沈砚的判断',
        value: '认为他有所隐瞒',
        valid_from_chapter: 1,
        valid_to_chapter: null,
        source_chapter_id: 'ch-1',
      },
      {
        id: 'fact-lu-evidence',
        attribute: '经手物证',
        value: '无名信',
        valid_from_chapter: 3,
        valid_to_chapter: null,
        source_chapter_id: 'ch-3',
      },
    ],
  },
  {
    id: 'char-zhou',
    name: '老周',
    aliases: ['周师傅'],
    role: '码头船工',
    description: '在码头修了半辈子船，声称见过登记簿上不存在的第三条船。',
    appearance_chapter_ids: ['ch-1', 'ch-2'],
    facts: [
      {
        id: 'fact-zhou-role',
        attribute: '身份',
        value: '码头船工',
        valid_from_chapter: 1,
        valid_to_chapter: null,
        source_chapter_id: 'ch-1',
      },
      {
        id: 'fact-zhou-alibi',
        attribute: '雾月十五日夜行踪',
        value: '在码头修船',
        valid_from_chapter: 1,
        valid_to_chapter: null,
        source_chapter_id: 'ch-1',
      },
      {
        id: 'fact-zhou-ship',
        attribute: '证词',
        value: '见过第三条船两次',
        valid_from_chapter: 2,
        valid_to_chapter: null,
        source_chapter_id: 'ch-2',
      },
    ],
  },
]

/** 人物关系：与后端 GET /books/{id}/relations 同形状，图谱与详情共用 */
export const SEED_RELATIONS: CharacterRelation[] = [
  {
    id: 'rel-shen-lu',
    book_id: 'book-1',
    from_character_id: 'char-shen',
    from_name: '沈砚',
    to_character_id: 'char-lu',
    to_name: '陆知微',
    label: '被调查者',
    description: '陆知微以停电夜的行踪为切口调查沈砚，两人由对峙转为合作。',
    valid_from_chapter: 1,
    source_chapter_id: 'ch-1',
    source_excerpt: '「停电的时候，你在哪里？」陆知微问。',
  },
  {
    id: 'rel-lu-zhou',
    book_id: 'book-1',
    from_character_id: 'char-lu',
    from_name: '陆知微',
    to_character_id: 'char-zhou',
    to_name: '老周',
    label: '待询问的证人',
    description: '老周是停电夜唯一在场的证人，陆知微尚未正式询问他。',
    valid_from_chapter: 1,
    source_chapter_id: 'ch-1',
    source_excerpt: '老周可以作证，那晚他一直在码头修船。',
  },
  {
    id: 'rel-shen-zhou',
    book_id: 'book-1',
    from_character_id: 'char-shen',
    from_name: '沈砚',
    to_character_id: 'char-zhou',
    to_name: '老周',
    label: '旧识',
    description: '同在码头讨生活多年，沈砚遇事第一个想到让老周作证。',
    valid_from_chapter: 1,
    source_chapter_id: 'ch-2',
    source_excerpt: '老周说他见过两次。',
  },
]

export interface SeedForeshadowing {
  id: string
  title: string
  status: ForeshadowStatus
  planted_chapter_id: string
  planted_excerpt: string
  planned_payoff: string
  related_clues: RelatedClue[]
}

export const SEED_FORESHADOWINGS: SeedForeshadowing[] = [
  {
    id: 'fs-key',
    title: '铜钥匙的深齿痕',
    status: 'open',
    planted_chapter_id: 'ch-1',
    planted_excerpt: '钥匙磨得发亮，齿痕却比寻常的深',
    planned_payoff: '揭示钥匙对应的锁：档案室，还是灯塔旧闸？',
    related_clues: [{ chapter_id: 'ch-2', excerpt: '沈砚把铜钥匙按在记录本上' }],
  },
  {
    id: 'fs-circle',
    title: '潮汐表上的红圈',
    status: 'in_progress',
    planted_chapter_id: 'ch-1',
    planted_excerpt: '他在潮汐表上圈出三个红色的日期',
    planned_payoff: '红圈不是潮汐，而是三个日期',
    related_clues: [{ chapter_id: 'ch-3', excerpt: '信里只有一句话：潮汐表上的红圈，不是潮汐。' }],
  },
  {
    id: 'fs-blackout',
    title: '停电的夜班',
    status: 'resolved',
    planted_chapter_id: 'ch-1',
    planted_excerpt: '「灯塔昨夜停了电。」',
    planned_payoff: '第二章交代灯塔恢复供电',
    related_clues: [{ chapter_id: 'ch-2', excerpt: '塔顶的灯在白天也亮着，像一只不肯闭上的眼睛' }],
  },
  {
    id: 'fs-father',
    title: '父亲的失踪',
    status: 'forgotten',
    planted_chapter_id: 'ch-3',
    planted_excerpt: '二十年前，他的父亲在灯塔上失踪',
    planned_payoff: '',
    related_clues: [],
  },
]

export interface SeedTimelineEvent {
  id: string
  chapter_id: string
  title: string
  description: string
  story_time: string
  order: number
  issue_id: string | null
  excerpt?: string
}

export const SEED_TIMELINE: SeedTimelineEvent[] = [
  {
    id: 'tl-1',
    chapter_id: 'ch-1',
    title: '潮水退得比往年都早',
    description: '沈砚在值班桌上摊开最后一卷潮汐表。',
    story_time: '雾月十六日 清晨',
    order: 1,
    issue_id: null,
    excerpt: '雾月十六日，潮水退得比往年都早',
  },
  {
    id: 'tl-2',
    chapter_id: 'ch-1',
    title: '灯塔停电',
    description: '值班记录记载的停电时段：二十一点到凌晨两点。',
    story_time: '雾月十五日 21:00 — 十六日 02:00',
    order: 2,
    issue_id: null,
    excerpt: '「灯塔昨夜停了电。」',
  },
  {
    id: 'tl-3',
    chapter_id: 'ch-1',
    title: '陆知微来到灯塔',
    description: '她带着旧录音笔，询问停电当晚的行踪。',
    story_time: '雾月十六日 白天',
    order: 3,
    issue_id: null,
    excerpt: '陆知微站在门口，雨水顺着她的帽檐往下淌',
  },
  {
    id: 'tl-4',
    chapter_id: 'ch-1',
    title: '无名信的日期与当天不符',
    description: '信上日期为雾月十七日，晚于本章当前时间。',
    story_time: '雾月十六日（信件标为雾月十七日）',
    order: 4,
    issue_id: 'issue-c1-letter-date',
    excerpt: '信上的日期是雾月十七日，可今天明明是雾月十六日',
  },
  {
    id: 'tl-5',
    chapter_id: 'ch-2',
    title: '陆知微登上旧灯塔',
    description: '她沿螺旋铁梯上行，找到正在换绷带的沈砚。',
    story_time: '雾月十七日 清晨',
    order: 1,
    issue_id: null,
    excerpt: '陆知微沿着螺旋铁梯往上走',
  },
  {
    id: 'tl-6',
    chapter_id: 'ch-2',
    title: '录音笔里只有潮声',
    description: '一段很长的沉默。',
    story_time: '雾月十七日 上午',
    order: 2,
    issue_id: null,
    excerpt: '录音里只有潮声，和一段很长的沉默',
  },
  {
    id: 'tl-7',
    chapter_id: 'ch-3',
    title: '无名信出现',
    description: '信中只有一句话：红圈不是潮汐。',
    story_time: '雾月十八日',
    order: 1,
    issue_id: null,
    excerpt: '无名信是用铅笔写的，字迹很轻',
  },
  {
    id: 'tl-8',
    chapter_id: 'ch-3',
    title: '沈砚的父亲在灯塔失踪',
    description: '港务局此后再未提及这个名字。',
    story_time: '二十年前',
    order: 2,
    issue_id: null,
    excerpt: '二十年前，他的父亲在灯塔上失踪',
  },
]

export interface SeedSetting {
  id: string
  name: string
  type: string
  keys: string[]
  content: string
}

export const SEED_SETTINGS: SeedSetting[] = [
  {
    id: 'setting-harbor',
    name: '雾港',
    type: 'location',
    keys: ['雾月', '潮汐', '灯塔'],
    content: '雾港是一座以潮汐和灯塔著称的小港，纪年使用「雾月」。',
  },
  {
    id: 'setting-tide-table',
    name: '潮汐表',
    type: 'item',
    keys: ['红圈', '铜钥匙'],
    content: '灯塔档案室保存的潮汐记录，红圈标记的日期另有含义。',
  },
]
