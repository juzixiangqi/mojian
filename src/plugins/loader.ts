/**
 * 前端插件宿主：按 plugins/<id>/frontend/index.tsx 约定发现前端入口，
 * 只加载后端 /api/plugins 里 enabled 的插件，逐个动态 import 并调用 register(ctx)。
 * 单个插件失败只记录，不影响内置面板与其它插件。
 */
import { IS_MOCK } from '../services/api'
import { API_BASE } from '../services/http'
import { jumpToText } from '../store/useJumpStore'
import { useAppStore } from '../store/useAppStore'
import { registerPanelTab } from './registry'
import type { Disposable, FrontendPluginContext } from './types'

/** 构建期扫描插件前端入口；非 eager，插件代码单独成 chunk */
const modules = import.meta.glob('/plugins/*/frontend/index.tsx')

export interface PluginLoadResult {
  id: string
  status: 'loaded' | 'skipped' | 'failed'
  reason?: string
}

interface PluginListItem {
  id: string
  enabled: boolean
  frontend_entry?: string | null
}

const results: PluginLoadResult[] = []

export function getPluginLoadResults(): PluginLoadResult[] {
  return results
}

function pluginIdOf(path: string): string {
  return path.split('/')[2] ?? ''
}

/** 插件拿到的能力集合：注册函数的返回值计入 disposables，注册中途失败可整体回滚 */
function createContext(id: string, disposables: Disposable[]): FrontendPluginContext {
  return {
    id,
    registerPanelTab: (tab) => {
      const dispose = registerPanelTab(tab)
      disposables.push(dispose)
      return dispose
    },
    ui: {
      openTab: (tabId) => useAppStore.getState().setActiveTab(tabId),
      jumpToText: (chapterId, start, end, excerpt) => jumpToText(chapterId, start, end, excerpt),
    },
  }
}

/** 启用清单：mock 模式没有后端插件表，直接全加载 */
async function loadEnabledIds(discovered: string[]): Promise<Set<string>> {
  if (IS_MOCK) return new Set(discovered)

  const response = await fetch(`${API_BASE}/plugins`)
  if (!response.ok) throw new Error(`GET /plugins 返回 ${response.status}`)
  const list = (await response.json()) as PluginListItem[]
  return new Set(list.filter((item) => item.enabled).map((item) => item.id))
}

export async function loadPlugins(): Promise<PluginLoadResult[]> {
  const discovered = Object.keys(modules).map(pluginIdOf).filter(Boolean)

  let enabledIds: Set<string>
  try {
    enabledIds = await loadEnabledIds(discovered)
  } catch (error) {
    // 拿不到启用清单时一个插件都不加载，内置面板照常工作
    const reason = error instanceof Error ? error.message : String(error)
    results.push({ id: '*', status: 'failed', reason })
    return results
  }

  for (const id of discovered) {
    if (!enabledIds.has(id)) {
      results.push({ id, status: 'skipped', reason: '未启用' })
      continue
    }

    const disposables: Disposable[] = []
    try {
      const loader = modules[`/plugins/${id}/frontend/index.tsx`]
      const mod = (await loader()) as { register?: (ctx: FrontendPluginContext) => unknown }
      if (typeof mod.register !== 'function') throw new Error('前端入口缺少 register(ctx)')

      const cleanup = await mod.register(createContext(id, disposables))
      if (typeof cleanup === 'function') disposables.push(cleanup as Disposable)
      results.push({ id, status: 'loaded' })
    } catch (error) {
      // 回滚这个插件已经注册的贡献点，避免半成品面板留在右栏
      for (const dispose of disposables.reverse()) {
        try {
          dispose()
        } catch {
          // 清理失败也忽略，不打扰写作
        }
      }
      results.push({ id, status: 'failed', reason: error instanceof Error ? error.message : String(error) })
    }
  }

  return results
}
