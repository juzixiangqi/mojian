import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/noto-serif-sc/chinese-simplified-400.css'
import '@fontsource/noto-serif-sc/latin-400.css'
import '@fontsource/noto-sans-sc/chinese-simplified-400.css'
import '@fontsource/noto-sans-sc/latin-400.css'
import './index.css'
import App from './App'
import { registerBuiltinPanels } from './plugins/builtin'
import { loadPlugins } from './plugins/loader'
import { applyTheme, useAppStore } from './store/useAppStore'

// 首屏渲染前同步主题类名，避免闪烁
applyTheme(useAppStore.getState().theme)

// 内置面板以内置插件身份进入右栏注册表
registerBuiltinPanels()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// 骨架渲染后再异步加载外部插件：新面板渐进出现，失败只影响自己
void loadPlugins()
