import { Bookmark } from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'
import type { PanelTabContribution } from './types'

function tab(id: string, order?: number): PanelTabContribution {
  return { id, label: id, icon: Bookmark, order, component: () => null }
}

/** 注册表是模块级单例，每个用例加载一份全新模块 */
async function loadRegistry() {
  vi.resetModules()
  return import('./registry')
}

describe('插件面板注册表', () => {
  it('按 order 升序排列，同 order 保持注册顺序，未给 order 的排最后', async () => {
    const { registerPanelTab, getPanelTabs } = await loadRegistry()
    registerPanelTab(tab('late', 20))
    registerPanelTab(tab('early', 10))
    registerPanelTab(tab('peer', 20))
    registerPanelTab(tab('fallback'))

    expect(getPanelTabs().map((item) => item.id)).toEqual(['early', 'late', 'peer', 'fallback'])
  })

  it('重复 id 直接报错，不覆盖已有面板', async () => {
    const { registerPanelTab, getPanelTabs } = await loadRegistry()
    registerPanelTab(tab('review', 10))
    expect(() => registerPanelTab(tab('review', 20))).toThrow('右栏 Tab 重复注册：review')
    expect(getPanelTabs()).toHaveLength(1)
    expect(getPanelTabs()[0].order).toBe(10)
  })

  it('dispose 会移除面板并通知订阅者', async () => {
    const { registerPanelTab, getPanelTabs, subscribePanelTabs } = await loadRegistry()
    const listener = vi.fn()
    const unsubscribe = subscribePanelTabs(listener)

    const dispose = registerPanelTab(tab('sample', 60))
    expect(listener).toHaveBeenCalledTimes(1)

    dispose()
    expect(listener).toHaveBeenCalledTimes(2)
    expect(getPanelTabs()).toEqual([])

    unsubscribe()
    registerPanelTab(tab('after-unsubscribe', 1))
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
