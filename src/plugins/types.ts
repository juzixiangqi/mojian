/**
 * 前端插件（贡献点）的公共类型。
 * 第一阶段落地右栏 Tab 注册表；第二阶段加入插件加载所需的上下文与面板 props。
 */
import type { ComponentType } from 'react'
import type { Chapter, Issue } from '../types/api'
import type { LucideIcon } from 'lucide-react'

/** 注册后可用它撤销注册；内置插件常驻，插件面板在卸载时调用 */
export type Disposable = () => void

/** 面板能拿到的只读数据与受控动作；插件不接触核心 store 实例 */
export interface PanelProps {
  bookId: string | null
  chapterId: string | null
  chapter: Chapter | null
  /** 当前章节的 issue 快照（含各状态） */
  issues: Issue[]
  ui: {
    openTab: (tabId: string) => void
    jumpToText: (chapterId: string, start: number, end: number, excerpt?: string) => void
  }
}

/** 右栏 Tab：插件唯一合法的面板入口 */
export interface PanelTabContribution {
  id: string
  label: string
  icon: LucideIcon
  /** 升序排列，内置插件固定 10..50，第三方默认 100 */
  order?: number
  component: ComponentType<PanelProps>
}

/** 插件 register(ctx) 拿到的能力集合 */
export interface FrontendPluginContext {
  id: string
  registerPanelTab: (tab: PanelTabContribution) => Disposable
  ui: PanelProps['ui']
}
