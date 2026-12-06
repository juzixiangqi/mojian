/** 模态对话框的键盘行为：Esc 交给调用方、Tab 在对话框内循环、关闭后焦点回到触发元素 */
import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

function focusableElements(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !(element instanceof HTMLInputElement && element.type === 'hidden'),
  )
}

export function useDialogFocus(
  open: boolean,
  dialogRef: RefObject<HTMLElement>,
  onEscape: () => void,
): void {
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape

  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (!dialog) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // 捕获阶段拦截：避免 App 的全局 Esc（退出沉浸模式）同时生效
        event.preventDefault()
        event.stopImmediatePropagation()
        onEscapeRef.current()
        return
      }
      if (event.key !== 'Tab') return

      const focusables = focusableElements(dialog)
      if (focusables.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement
      if (!dialog.contains(active)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
        return
      }
      if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    window.addEventListener('keydown', handleKeyDown, true)
    dialog.focus()
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      previous?.focus()
    }
  }, [open, dialogRef])
}
