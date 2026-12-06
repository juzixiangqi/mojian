/** 右栏：辅助面板。面板清单来自插件注册表，可折叠为 48px 图标条 */
import { useEffect, useMemo, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { PanelRightClose, PanelRightOpen } from 'lucide-react'
import { usePanelTabs } from '../../plugins/registry'
import type { PanelProps } from '../../plugins/types'
import { useBookStore } from '../../store/useBookStore'
import { useIssueStore } from '../../store/useIssueStore'
import { jumpToText } from '../../store/useJumpStore'
import { useAppStore } from '../../store/useAppStore'
import type { Issue } from '../../types/api'

const NO_ISSUES: Issue[] = []

export function RightPanel() {
  const collapsed = useAppStore((state) => state.rightCollapsed)
  const activeTab = useAppStore((state) => state.activeTab)
  const setCollapsed = useAppStore((state) => state.setRightCollapsed)
  const setActiveTab = useAppStore((state) => state.setActiveTab)
  const book = useBookStore((state) => state.book)
  const chapter = useBookStore((state) => state.chapter)
  const issuesByChapter = useIssueStore((state) => state.issuesByChapter)

  const tabs = usePanelTabs()
  /** 已注册的 activeTab 才渲染；未注册（极端情况）回落到第一个面板 */
  const currentTab = tabs.some((tab) => tab.id === activeTab) ? activeTab : (tabs[0]?.id ?? activeTab)

  /** Tab 首次打开时才挂载，之后保持挂载以保留各自的滚动与表单状态 */
  const [visited, setVisited] = useState<string[]>(currentTab ? [currentTab] : [])

  useEffect(() => {
    setVisited((previous) => (currentTab && !previous.includes(currentTab) ? [...previous, currentTab] : previous))
  }, [currentTab])

  /** 左右方向键在 Tab 间切换 */
  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const step = event.key === 'ArrowRight' ? 1 : -1
    const next = tabs[(index + step + tabs.length) % tabs.length]
    setActiveTab(next.id)
    document.getElementById(`tab-${next.id}`)?.focus()
  }

  /** 面板只拿到只读快照与受控动作，不接触 store 实例 */
  const panelProps = useMemo<PanelProps>(
    () => ({
      bookId: book?.id ?? null,
      chapterId: chapter?.id ?? null,
      chapter,
      issues: (chapter && issuesByChapter[chapter.id]) || NO_ISSUES,
      ui: {
        openTab: (tabId) => setActiveTab(tabId),
        jumpToText: (chapterId, start, end, excerpt) => jumpToText(chapterId, start, end, excerpt),
      },
    }),
    [book, chapter, issuesByChapter, setActiveTab],
  )

  return (
    <aside
      aria-label="辅助面板"
      className={`flex h-full shrink-0 flex-col border-l border-border bg-panel transition-[width] duration-150 ease-out ${
        collapsed ? 'w-[48px]' : 'w-[420px]'
      }`}
    >
      {collapsed ? (
        <div className="flex flex-1 flex-col items-center gap-1 py-2">
          {tabs.map((tab) => {
            const Icon = tab.icon
            const active = tab.id === currentTab
            return (
              <button
                key={tab.id}
                type="button"
                title={tab.label}
                aria-label={tab.label}
                onClick={() => {
                  setActiveTab(tab.id)
                  setCollapsed(false)
                }}
                className={`flex h-9 w-9 items-center justify-center rounded-md ${
                  active ? 'bg-bg text-ink shadow-panel' : 'text-muted hover:bg-hover hover:text-ink'
                }`}
              >
                <Icon className="h-4 w-4" />
              </button>
            )
          })}
          <button
            type="button"
            title="展开面板"
            aria-label="展开面板"
            onClick={() => setCollapsed(false)}
            className="mt-auto flex h-9 w-9 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink"
          >
            <PanelRightOpen className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <>
          <div className="relative shrink-0 border-b border-border px-2 pt-2">
            {/* 面板多了以后换行排布，保证每个标签都能看到；折叠按钮固定在右上 */}
            <div role="tablist" aria-label="辅助面板" className="flex flex-wrap items-center gap-1 pr-9">
              {tabs.map((tab, index) => {
                const Icon = tab.icon
                const active = tab.id === currentTab
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`tab-${tab.id}`}
                    aria-selected={active}
                    aria-controls={`panel-${tab.id}`}
                    tabIndex={active ? 0 : -1}
                    onClick={() => setActiveTab(tab.id)}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                    className={`flex w-[68px] items-center justify-center gap-1 rounded-md px-1.5 py-2 text-[13px] whitespace-nowrap ${
                      active ? 'bg-bg text-ink shadow-panel' : 'text-muted hover:bg-hover hover:text-ink'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {tab.label}
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              title="折叠面板"
              aria-label="折叠面板"
              onClick={() => setCollapsed(true)}
              className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink"
            >
              <PanelRightClose className="h-4 w-4" />
            </button>
          </div>

          <div className="min-h-0 flex-1">
            {tabs
              .filter((tab) => visited.includes(tab.id))
              .map((tab) => {
                const Panel = tab.component
                return (
                  <div
                    key={tab.id}
                    role="tabpanel"
                    id={`panel-${tab.id}`}
                    aria-labelledby={`tab-${tab.id}`}
                    hidden={tab.id !== currentTab}
                    className="h-full"
                  >
                    <Panel {...panelProps} />
                  </div>
                )
              })}
          </div>
        </>
      )}
    </aside>
  )
}
