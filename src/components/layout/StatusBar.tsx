/** 底部状态栏：字数 | 保存状态 | 分析状态，右侧为主题与沉浸模式开关 */
import { Maximize2, Minimize2, Moon, Sun } from 'lucide-react'
import { useAppStore } from '../../store/useAppStore'
import { useBookStore } from '../../store/useBookStore'
import { useIssueStore } from '../../store/useIssueStore'
import { formatClock } from '../../utils/format'

export function StatusBar() {
  const wordCount = useBookStore((state) => state.wordCount)
  const chapterId = useBookStore((state) => state.chapter?.id ?? null)
  const saveState = useBookStore((state) => (chapterId ? state.saveStates[chapterId] : undefined))

  const analyzingChapterId = useIssueStore((state) => state.analyzingChapterId)
  const analysisError = useIssueStore((state) => state.analysisError)
  const unseen = useIssueStore((state) => (chapterId ? state.unseenByChapter[chapterId] : undefined))
  const markSeen = useIssueStore((state) => state.markSeen)

  const theme = useAppStore((state) => state.theme)
  const toggleTheme = useAppStore((state) => state.toggleTheme)
  const immersive = useAppStore((state) => state.immersive)
  const setImmersive = useAppStore((state) => state.setImmersive)
  const setActiveTab = useAppStore((state) => state.setActiveTab)
  const setRightCollapsed = useAppStore((state) => state.setRightCollapsed)
  const workspace = useAppStore((state) => state.workspace)

  const saveStatus = saveState?.status ?? 'idle'
  const saveText = (() => {
    if (saveStatus === 'saving') return '保存中…'
    if (saveStatus === 'conflict') return '保存冲突：服务器有更新版本'
    if (saveStatus === 'error') return `保存失败：${saveState?.error ?? '未知错误'}`
    if (saveStatus === 'saved') return `已保存 ${formatClock(saveState?.savedAt ?? null)}`
    return '已保存'
  })()

  const analyzing = chapterId !== null && analyzingChapterId === chapterId
  const unseenCount = unseen?.length ?? 0

  return (
    <footer className="flex h-[28px] shrink-0 items-center justify-between border-t border-border bg-panel px-3 text-[12px] text-muted">
      {workspace === 'settings' ? (
        <div className="flex min-w-0 items-center gap-4">
          <span>设定集</span>
          <span className="truncate">自由书写会先成为草稿，AI 整理后逐条确认才会写入设定库。</span>
        </div>
      ) : (
        <div className="flex min-w-0 items-center gap-4">
          <span className="font-mono">{wordCount} 字</span>
          <span className={saveStatus === 'error' ? 'text-error' : saveStatus === 'conflict' ? 'text-warning' : undefined}>
            {saveText}
          </span>

          {/* 保存成功但索引没重建：只做提示，不算失败 */}
          {saveState?.reindexFailed ? <span className="text-warning">检索索引待重建</span> : null}

          {analyzing ? <span>分析中…</span> : null}

          {!analyzing && analysisError ? (
            <span className="truncate text-error" title={analysisError}>
              {analysisError}
            </span>
          ) : null}

          {!analyzing && unseenCount > 0 ? (
            <button
              type="button"
              onClick={() => {
                setRightCollapsed(false)
                setActiveTab('review')
                if (chapterId) markSeen(chapterId)
              }}
              className="rounded px-1 text-ink underline decoration-border underline-offset-2 hover:decoration-ink"
            >
              {unseenCount} 项新发现
            </button>
          ) : null}
        </div>
      )}

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          title="沉浸模式（Ctrl+Shift+F）"
          aria-pressed={immersive}
          onClick={() => setImmersive(!immersive)}
          className="flex items-center gap-1 rounded px-2 py-0.5 hover:bg-hover hover:text-ink"
        >
          {immersive ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          沉浸
        </button>
        <button
          type="button"
          title="切换明暗主题"
          onClick={toggleTheme}
          className="flex items-center gap-1 rounded px-2 py-0.5 hover:bg-hover hover:text-ink"
        >
          {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          {theme === 'dark' ? '亮色' : '暗色'}
        </button>
      </div>
    </footer>
  )
}
