/** 问答 Tab：作者提问 → 回答 + 原文引用；不生成任何新情节 */
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { Send } from 'lucide-react'
import { useBookStore } from '../../store/useBookStore'
import { jumpToText } from '../../store/useJumpStore'
import { useQaStore } from '../../store/useQaStore'
import type { QaMessage } from '../../store/useQaStore'
import { chapterTitle, useChapterMap } from '../../utils/chapters'
import { quoteExcerpt } from '../../utils/format'
import { EmptyState } from '../common/EmptyState'

function Message({ message }: { message: QaMessage }) {
  const chapters = useChapterMap()

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] rounded-md border border-border bg-bg px-3 py-2 text-[13px] leading-relaxed text-ink">
          {message.content}
        </p>
      </div>
    )
  }

  return (
    <div>
      <p className={`text-[13px] leading-relaxed ${message.failed ? 'text-error' : 'text-ink'}`}>
        {message.content}
      </p>
      {message.citations && message.citations.length > 0 ? (
        <ul className="mt-2 space-y-1.5">
          {message.citations.map((citation, index) => (
            <li key={`${citation.chapter_id}-${index}`}>
              <button
                type="button"
                onClick={() =>
                  jumpToText(citation.chapter_id, citation.start_offset, citation.end_offset, citation.excerpt)
                }
                className="block w-full rounded-md border border-border bg-bg p-2.5 text-left hover:bg-hover"
              >
                <span className="text-[11px] text-muted">{chapterTitle(chapters, citation.chapter_id)}</span>
                <p className="mt-1 font-serif text-[13px] leading-relaxed text-ink">
                  {quoteExcerpt(citation.excerpt)}
                </p>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export function QaTab() {
  const bookId = useBookStore((state) => state.book?.id ?? null)
  const messages = useQaStore((state) => state.messages)
  const asking = useQaStore((state) => state.asking)
  const ask = useQaStore((state) => state.ask)

  const [question, setQuestion] = useState('')
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, asking])

  const submit = () => {
    if (!bookId || asking || !question.trim()) return
    const text = question
    setQuestion('')
    void ask(bookId, text)
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    submit()
  }

  /** Enter 发送，Shift+Enter 换行 */
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    submit()
  }

  return (
    <div className="flex h-full flex-col">
      <p className="shrink-0 border-b border-border px-4 py-2 text-[12px] text-muted">
        回答仅基于你的正文检索，不生成任何新情节。
      </p>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {messages.length === 0 ? (
          <EmptyState title="有疑问就问我。" hint="我会只在你写下的文字里找答案，并附上原文引用。" />
        ) : null}

        {messages.map((message) => (
          <Message key={message.id} message={message} />
        ))}

        {asking ? <p className="text-[12px] text-muted">正在检索正文…</p> : null}
        <div ref={bottomRef} />
      </div>

      <form onSubmit={handleSubmit} className="shrink-0 border-t border-border p-3">
        <div className="flex items-end gap-2">
          <textarea
            value={question}
            rows={2}
            placeholder="问一个关于你正文的问题…"
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={handleKeyDown}
            className="min-w-0 flex-1 resize-none rounded-md border border-border bg-bg px-2.5 py-2 text-[13px] leading-relaxed text-ink outline-none focus:border-info"
          />
          <button
            type="submit"
            disabled={asking || !question.trim()}
            aria-label="发送"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border text-muted hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </form>
    </div>
  )
}
