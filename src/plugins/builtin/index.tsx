/**
 * 内置面板插件：把内置的 Tab 以内置插件的形式注册到注册表。
 * order 10..56 与改造前的 Tab 顺序一一对应（设定 55、账本 56）；标签、图标、组件沿用各自实现。
 */
import { Bookmark, Brain, Clock, FileSearch, MessageCircle, Settings2, Users, Wallet } from 'lucide-react'
import { CharactersTab } from '../../components/panel/CharactersTab'
import { ForeshadowTab } from '../../components/panel/ForeshadowTab'
import { LedgerTab } from '../../components/panel/LedgerTab'
import { MemoryTab } from '../../components/panel/MemoryTab'
import { QaTab } from '../../components/panel/QaTab'
import { ReviewTab } from '../../components/panel/ReviewTab'
import { SettingsTab } from '../../components/panel/SettingsTab'
import { TimelineTab } from '../../components/panel/TimelineTab'
import { registerPanelTab } from '../registry'

let registered = false

export function registerBuiltinPanels(): void {
  if (registered) return
  registered = true

  registerPanelTab({ id: 'review', label: '审阅', icon: FileSearch, order: 10, component: ReviewTab })
  registerPanelTab({ id: 'characters', label: '人物', icon: Users, order: 20, component: CharactersTab })
  registerPanelTab({ id: 'foreshadow', label: '伏笔', icon: Bookmark, order: 30, component: ForeshadowTab })
  registerPanelTab({ id: 'timeline', label: '时间线', icon: Clock, order: 40, component: TimelineTab })
  registerPanelTab({ id: 'memory', label: '记忆', icon: Brain, order: 45, component: MemoryTab })
  registerPanelTab({ id: 'qa', label: '问答', icon: MessageCircle, order: 50, component: QaTab })
  registerPanelTab({ id: 'settings', label: '设定', icon: Settings2, order: 55, component: SettingsTab })
  registerPanelTab({ id: 'ledger', label: '账本', icon: Wallet, order: 56, component: LedgerTab })
}
