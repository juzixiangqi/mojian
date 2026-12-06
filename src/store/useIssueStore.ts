/** 审阅 issue 与分析任务状态 */
import { create } from 'zustand'
import { api } from '../services/api'
import type { Issue, IssueStatus, Job } from '../types/api'
import { delay, toMessage } from '../utils/format'
import { buildForeshadowTitle } from '../utils/issueMeta'
import { useAppStore } from './useAppStore'
import { useForeshadowStore } from './useForeshadowStore'

/** 同一章节 60 秒内不重复触发分析 */
const ANALYZE_THROTTLE_MS = 60_000
const JOB_POLL_INTERVAL_MS = 1000
/** 真实后端的分析要跑 LLM，单章可能耗时数分钟，轮询上限放宽到 5 分钟 */
const JOB_POLL_LIMIT = 300

interface IssueState {
  issuesByChapter: Record<string, Issue[]>
  loading: boolean
  analyzingChapterId: string | null
  analysisError: string | null
  lastAnalyzeAt: Record<string, number>
  /** 每个章节尚未被作者看到的新发现，用于状态栏「N 项新发现」 */
  unseenByChapter: Record<string, string[]>
  focusedIssueId: string | null
  focusNonce: number
  loadIssues: (chapterId: string) => Promise<void>
  runAnalysis: (chapterId: string) => Promise<void>
  setIssueStatus: (issueId: string, status: IssueStatus) => Promise<void>
  registerForeshadow: (issue: Issue, bookId: string) => Promise<void>
  markSeen: (chapterId: string) => void
  focusIssue: (issueId: string) => void
}

async function pollJob(jobId: string): Promise<Job> {
  for (let attempt = 0; attempt < JOB_POLL_LIMIT; attempt += 1) {
    const job = await api.getJob(jobId)
    if (job.status === 'done' || job.status === 'error') return job
    await delay(JOB_POLL_INTERVAL_MS)
  }
  throw new Error('分析超时，请稍后重试')
}

function findChapterId(issuesByChapter: Record<string, Issue[]>, issueId: string): string | null {
  for (const [chapterId, issues] of Object.entries(issuesByChapter)) {
    if (issues.some((issue) => issue.id === issueId)) return chapterId
  }
  return null
}

function patchIssue(issuesByChapter: Record<string, Issue[]>, issueId: string, patch: Partial<Issue>) {
  const chapterId = findChapterId(issuesByChapter, issueId)
  if (!chapterId) return issuesByChapter
  return {
    ...issuesByChapter,
    [chapterId]: issuesByChapter[chapterId].map((issue) => (issue.id === issueId ? { ...issue, ...patch } : issue)),
  }
}

export const useIssueStore = create<IssueState>((set, get) => ({
  issuesByChapter: {},
  loading: false,
  analyzingChapterId: null,
  analysisError: null,
  lastAnalyzeAt: {},
  unseenByChapter: {},
  focusedIssueId: null,
  focusNonce: 0,

  loadIssues: async (chapterId) => {
    set({ loading: true })
    try {
      const issues = await api.listIssues(chapterId)
      set((state) => ({ issuesByChapter: { ...state.issuesByChapter, [chapterId]: issues }, loading: false }))
    } catch (error) {
      set({ loading: false, analysisError: toMessage(error) })
    }
  },

  runAnalysis: async (chapterId) => {
    const now = Date.now()
    if (now - (get().lastAnalyzeAt[chapterId] ?? 0) < ANALYZE_THROTTLE_MS) return

    /** 后端每次分析都会重建 open 条目（id 变化），所以用「类型+位置+文案」识别是否是新发现 */
    const signature = (issue: Issue) => `${issue.type}|${issue.start_offset}|${issue.end_offset}|${issue.message}`
    const previousSignatures = new Set((get().issuesByChapter[chapterId] ?? []).map(signature))

    set((state) => ({
      lastAnalyzeAt: { ...state.lastAnalyzeAt, [chapterId]: now },
      analyzingChapterId: chapterId,
      analysisError: null,
    }))

    try {
      const { job_id: jobId } = await api.analyzeChapter(chapterId)
      const job = await pollJob(jobId)
      if (job.status === 'error') throw new Error(job.message || '分析失败')

      const issues = await api.listIssues(chapterId)
      set((state) => ({
        issuesByChapter: { ...state.issuesByChapter, [chapterId]: issues },
        unseenByChapter: {
          ...state.unseenByChapter,
          [chapterId]: issues
            .filter((issue) => issue.status === 'open' && !previousSignatures.has(signature(issue)))
            .map((issue) => issue.id),
        },
      }))
    } catch (error) {
      // 触发阶段就失败（例如未配置 LLM 时后端直接 400）不算「已分析过」，
      // 清掉节流时间戳，配好 LLM 后可以立刻重试
      set((state) => {
        const lastAnalyzeAt = { ...state.lastAnalyzeAt }
        delete lastAnalyzeAt[chapterId]
        return { analysisError: toMessage(error), lastAnalyzeAt }
      })
    } finally {
      set((state) => ({
        analyzingChapterId: state.analyzingChapterId === chapterId ? null : state.analyzingChapterId,
      }))
    }
  },

  setIssueStatus: async (issueId, status) => {
    const snapshot = get().issuesByChapter
    if (!findChapterId(snapshot, issueId)) return
    set({ issuesByChapter: patchIssue(snapshot, issueId, { status }) })
    try {
      const updated = await api.updateIssueStatus(issueId, status)
      set((state) => ({ issuesByChapter: patchIssue(state.issuesByChapter, issueId, { status: updated.status }) }))
    } catch (error) {
      set({ issuesByChapter: snapshot, analysisError: toMessage(error) })
    }
  },

  /** 伏笔确认流程：登记为伏笔 → issue 视为已处理 → 跳到伏笔看板对应列 */
  registerForeshadow: async (issue, bookId) => {
    try {
      await useForeshadowStore.getState().create(bookId, {
        title: buildForeshadowTitle(issue.excerpt),
        status: 'open',
        planted_chapter_id: issue.chapter_id,
        planted_excerpt: issue.excerpt,
        planned_payoff: '',
      })
      await get().setIssueStatus(issue.id, 'resolved')
      useForeshadowStore.getState().select(null)
      useAppStore.getState().setRightCollapsed(false)
      useAppStore.getState().setActiveTab('foreshadow')
    } catch (error) {
      set({ analysisError: toMessage(error) })
    }
  },

  markSeen: (chapterId) =>
    set((state) => ({ unseenByChapter: { ...state.unseenByChapter, [chapterId]: [] } })),

  focusIssue: (issueId) => set((state) => ({ focusedIssueId: issueId, focusNonce: state.focusNonce + 1 })),
}))
