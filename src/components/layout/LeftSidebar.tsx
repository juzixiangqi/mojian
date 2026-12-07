/** 左栏：书名、章节树、底部「新建章节」 */
import { useEffect, useRef, useState } from 'react'
import { BookOpen, ClipboardList, Plus, Stethoscope, Upload } from 'lucide-react'
import { useAppStore } from '../../store/useAppStore'
import { useBookStore } from '../../store/useBookStore'
import { BookCheckupDialog } from './BookCheckupDialog'
import { CheckupReportDialog } from './CheckupReportDialog'
import { ImportTxtDialog } from './ImportTxtDialog'

export function LeftSidebar() {
  const book = useBookStore((state) => state.book)
  const chapters = useBookStore((state) => state.chapters)
  const currentChapterId = useBookStore((state) => state.chapter?.id ?? null)
  const selectChapter = useBookStore((state) => state.selectChapter)
  const createChapter = useBookStore((state) => state.createChapter)
  const workspace = useAppStore((state) => state.workspace)
  const setWorkspace = useAppStore((state) => state.setWorkspace)

  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [checkupOpen, setCheckupOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (creating) inputRef.current?.focus()
  }, [creating])

  const submit = async () => {
    const trimmed = title.trim()
    if (!trimmed) return
    setCreating(false)
    setTitle('')
    await createChapter(trimmed)
  }

  return (
    <>
      <aside className="flex h-full w-[240px] shrink-0 flex-col border-r border-border bg-panel">
        <div className="px-5 pt-6 pb-4">
          <p className="text-[11px] tracking-[0.24em] text-muted">墨鉴</p>
          <h1 className="mt-1 truncate font-serif text-[18px] text-ink" title={book?.title}>
            {book?.title}
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink"
            >
              <Upload className="h-3.5 w-3.5" />
              导入 TXT
            </button>
            <button
              type="button"
              onClick={() => setCheckupOpen(true)}
              disabled={!book}
              className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40"
            >
              <Stethoscope className="h-3.5 w-3.5" />
              全书体检
            </button>
            <button
              type="button"
              onClick={() => setReportOpen(true)}
              disabled={!book}
              className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40"
            >
              <ClipboardList className="h-3.5 w-3.5" />
              体检报告
            </button>
          </div>
        </div>

      <nav aria-label="章节" className="min-h-0 flex-1 overflow-y-auto px-2">
        <ul className="space-y-0.5">
          {chapters.map((chapter) => {
            const active = chapter.id === currentChapterId
            return (
              <li key={chapter.id}>
                <button
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  onClick={() => {
                    setWorkspace('write')
                    void selectChapter(chapter.id)
                  }}
                  className={`block w-full truncate rounded-md px-3 py-2 text-left text-[14px] ${
                    active ? 'bg-bg text-ink shadow-panel' : 'text-muted hover:bg-hover hover:text-ink'
                  }`}
                  title={chapter.title}
                >
                  {chapter.title}
                </button>
              </li>
            )
          })}
        </ul>
      </nav>

      <div className="border-t border-border p-3">
        {creating ? (
          <input
            ref={inputRef}
            value={title}
            placeholder="章节标题，回车创建"
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit()
              if (event.key === 'Escape') {
                setCreating(false)
                setTitle('')
              }
            }}
            onBlur={() => {
              if (!title.trim()) setCreating(false)
            }}
            className="w-full rounded-md border border-border bg-bg px-3 py-2 text-[14px] text-ink outline-none focus:border-info"
          />
        ) : (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setWorkspace('write')
                setCreating(true)
              }}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-3 py-2 text-[14px] text-muted hover:bg-hover hover:text-ink"
            >
              <Plus className="h-4 w-4 shrink-0" />
              新建章节
            </button>
            <button
              type="button"
              onClick={() => {
                setCreating(false)
                setTitle('')
                setWorkspace(workspace === 'settings' ? 'write' : 'settings')
              }}
              aria-pressed={workspace === 'settings'}
              title={workspace === 'settings' ? '返回写作' : '打开设定集'}
              className={`flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-[14px] ${
                workspace === 'settings'
                  ? 'bg-bg text-ink shadow-panel'
                  : 'text-muted hover:bg-hover hover:text-ink'
              }`}
            >
              <BookOpen className="h-4 w-4" />
              设定
            </button>
          </div>
        )}
      </div>
    </aside>
    <ImportTxtDialog open={importOpen} onClose={() => setImportOpen(false)} />
    <BookCheckupDialog
      open={checkupOpen}
      bookId={book?.id ?? null}
      onClose={() => setCheckupOpen(false)}
      onOpenReport={() => {
        setCheckupOpen(false)
        setReportOpen(true)
      }}
    />
    <CheckupReportDialog
      open={reportOpen}
      bookId={book?.id ?? null}
      bookTitle={book?.title ?? ''}
      onClose={() => setReportOpen(false)}
      onStartCheckup={() => {
        setReportOpen(false)
        setCheckupOpen(true)
      }}
    />
    </>
  )
}
