/**
 * 前端贡献点注册表：右栏 Tab。
 * 内核不写死面板清单，内置的 5 个 Tab 与外部插件走同一条注册路径。
 */
import { useSyncExternalStore } from 'react'
import type { PanelProps, PanelTabContribution, Disposable } from './types'

interface Entry {
  tab: PanelTabContribution
  /** 同 order 时按注册先后排序，保证内置顺序稳定 */
  seq: number
}

const DEFAULT_ORDER = 100

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
let seq = 0
/** 快照缓存：内容不变时返回同一数组，避免 useSyncExternalStore 反复渲染 */
let snapshot: PanelTabContribution[] = []

function recompute(): void {
  snapshot = [...entries.values()]
    .sort((a, b) => (a.tab.order ?? DEFAULT_ORDER) - (b.tab.order ?? DEFAULT_ORDER) || a.seq - b.seq)
    .map((entry) => entry.tab)
  for (const listener of listeners) listener()
}

/** 注册一个右栏 Tab；id 重复直接报错，避免同一位置出现两个面板 */
export function registerPanelTab(tab: PanelTabContribution): Disposable {
  if (entries.has(tab.id)) {
    throw new Error(`右栏 Tab 重复注册：${tab.id}`)
  }
  entries.set(tab.id, { tab, seq: seq++ })
  recompute()
  return () => {
    if (entries.delete(tab.id)) recompute()
  }
}

/** 已注册的 Tab，按 order 升序（同 order 保持注册顺序） */
export function getPanelTabs(): PanelTabContribution[] {
  return snapshot
}

export function subscribePanelTabs(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 组件里用：插件异步加载后 Tab 会自动出现 */
export function usePanelTabs(): PanelTabContribution[] {
  return useSyncExternalStore(subscribePanelTabs, getPanelTabs, getPanelTabs)
}

/** 面板 props 里的受控动作由宿主统一构造，插件拿不到 store */
export type PanelUi = PanelProps['ui']
