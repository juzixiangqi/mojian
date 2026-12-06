/**
 * 内置面板插件：把内置的 Tab 以内置插件的形式注册到注册表。
 * order 10..55 与改造前的 Tab 顺序一一对应（「设定」排在「问答」之后）；标签、图标、组件沿用各自实现。
 */
import { Bookmark, Clock, FileSearch, MessageCircle, Settings2, Users } from 'lucide-react'
import { CharactersTab } from '../../components/panel/CharactersTab'
import { ForeshadowTab } from '../../components/panel/ForeshadowTab'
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
  registerPanelTab({ id: 'qa', label: '问答', icon: MessageCircle, order: 50, component: QaTab })
  registerPanelTab({ id: 'settings', label: '设定', icon: Settings2, order: 55, component: SettingsTab })
}
