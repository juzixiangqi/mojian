/** 界面级状态：主题、右栏折叠、当前 Tab、沉浸模式 */
import { create } from 'zustand'

/** 内置 Tab 的 id 常量；插件 Tab 通过注册表追加，类型上允许任意字符串 */
export type CoreTabId = 'review' | 'characters' | 'foreshadow' | 'timeline' | 'qa'
export type PanelTab = CoreTabId | (string & {})
export type Theme = 'light' | 'dark'
/** 主区域当前展示写作区还是独立设定页 */
export type Workspace = 'write' | 'settings'

const THEME_STORAGE_KEY = 'mojian.theme'

function readInitialTheme(): Theme {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle('dark', theme === 'dark')
}

interface AppState {
  theme: Theme
  rightCollapsed: boolean
  activeTab: PanelTab
  immersive: boolean
  workspace: Workspace
  setTheme: (theme: Theme) => void
  toggleTheme: () => void
  setRightCollapsed: (collapsed: boolean) => void
  setActiveTab: (tab: PanelTab) => void
  setImmersive: (immersive: boolean) => void
  setWorkspace: (workspace: Workspace) => void
}

export const useAppStore = create<AppState>((set, get) => ({
  theme: readInitialTheme(),
  rightCollapsed: false,
  activeTab: 'review',
  immersive: false,
  workspace: 'write',

  setTheme: (theme) => {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // 隐私模式下写入失败时忽略，主题仍在本次会话内生效
    }
    applyTheme(theme)
    set({ theme })
  },

  toggleTheme: () => get().setTheme(get().theme === 'dark' ? 'light' : 'dark'),
  setRightCollapsed: (rightCollapsed) => set({ rightCollapsed }),
  setActiveTab: (activeTab) => set({ activeTab }),
  setImmersive: (immersive) => set({ immersive }),
  setWorkspace: (workspace) => set({ workspace }),
}))
