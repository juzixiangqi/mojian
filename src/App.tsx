/** 应用外壳：三栏布局、沉浸模式快捷键、首次进入时的书籍创建 */
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { EditorPane } from './components/editor/EditorPane'
import { LeftSidebar } from './components/layout/LeftSidebar'
import { RightPanel } from './components/layout/RightPanel'
import { StatusBar } from './components/layout/StatusBar'
import { SettingsPage } from './components/settings/SettingsPage'
import { useAppStore } from './store/useAppStore'
import { useBookStore } from './store/useBookStore'

/** 没有任何书籍时的引导页 */
function BookOnboarding() {
  const createBook = useBookStore((state) => state.createBook)
  const error = useBookStore((state) => state.error)
  const [title, setTitle] = useState('')

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!title.trim()) return
    void createBook(title.trim())
  }

  return (
    <div className="flex h-screen items-center justify-center bg-bg px-6">
      <form onSubmit={handleSubmit} className="w-full max-w-[360px]">
        <h1 className="font-serif text-[22px] text-ink">墨鉴</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-muted">先给这本书起个名字。</p>
        <input
          value={title}
          placeholder="书名"
          onChange={(event) => setTitle(event.target.value)}
          className="mt-4 w-full rounded-md border border-border bg-bg px-3 py-2 text-[14px] text-ink outline-none focus:border-info"
        />
        {error ? <p className="mt-2 text-[12px] text-error">{error}</p> : null}
        <button
          type="submit"
          disabled={!title.trim()}
          className="mt-4 rounded-md border border-ink px-3 py-1.5 text-[13px] text-ink hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          开始写作
        </button>
      </form>
    </div>
  )
}

export default function App() {
  const init = useBookStore((state) => state.init)
  const loading = useBookStore((state) => state.loading)
  const book = useBookStore((state) => state.book)
  const immersive = useAppStore((state) => state.immersive)
  const setImmersive = useAppStore((state) => state.setImmersive)
  const workspace = useAppStore((state) => state.workspace)
  const setWorkspace = useAppStore((state) => state.setWorkspace)

  useEffect(() => {
    void init()
  }, [init])

  /** 沉浸模式属于写作场景，进入时自动回到正文 */
  useEffect(() => {
    if (immersive) setWorkspace('write')
  }, [immersive, setWorkspace])

  /** Ctrl+Shift+F 进入/退出沉浸模式，Esc 退出 */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setImmersive(false)
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setImmersive(!useAppStore.getState().immersive)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [setImmersive])

  if (loading && !book) {
    return (
      <div className="flex h-screen items-center justify-center bg-bg text-[13px] text-muted">加载中…</div>
    )
  }

  if (!book) return <BookOnboarding />

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bg text-ink">
      <div className="flex min-h-0 flex-1">
        {immersive ? null : <LeftSidebar />}
        <main className="min-w-0 flex-1">
          {immersive || workspace === 'write' ? <EditorPane /> : <SettingsPage />}
        </main>
        {immersive || workspace === 'settings' ? null : <RightPanel />}
      </div>
      <StatusBar />
    </div>
  )
}
