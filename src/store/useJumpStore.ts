/** 正文定位请求：列表、引用、证据点击后跳到正文指定位置 */
import { create } from 'zustand'
import { useBookStore } from './useBookStore'

export interface JumpRequest {
  chapterId: string
  startOffset: number
  endOffset: number
  /** 原文摘录：正文被编辑后据此重新定位 */
  excerpt?: string
  nonce: number
}

interface JumpState {
  request: JumpRequest | null
  jumpTo: (chapterId: string, startOffset: number, endOffset: number, excerpt?: string) => void
  clear: () => void
}

let jumpNonce = 0

export const useJumpStore = create<JumpState>((set) => ({
  request: null,
  jumpTo: (chapterId, startOffset, endOffset, excerpt) => {
    jumpNonce += 1
    set({ request: { chapterId, startOffset, endOffset, excerpt, nonce: jumpNonce } })
  },
  clear: () => set({ request: null }),
}))

/** 跳到某章节正文的指定范围；跨章节时先切换章节，编辑器就绪后再滚动定位 */
export function jumpToText(chapterId: string, startOffset: number, endOffset: number, excerpt?: string): void {
  useJumpStore.getState().jumpTo(chapterId, startOffset, endOffset, excerpt)
  if (useBookStore.getState().chapter?.id !== chapterId) {
    void useBookStore.getState().selectChapter(chapterId)
  }
}
