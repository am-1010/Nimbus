/** True while the person is typing in a field, where keys belong to the field. */
export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

/**
 * What a key asks for when no field has focus. A number picks a tab on the
 * Today page (0 is the first). Null means the key isn't a shortcut.
 */
export type Shortcut = 'new' | 'search' | 'today' | 'week' | 'prev' | 'next' | 'close' | number

type KeyPress = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>

export const shortcutFor = (e: KeyPress): Shortcut | null => {
  const key = e.key.toLowerCase()
  // ⌘F (Ctrl + F on Windows) is the one shortcut with a modifier.
  if (e.metaKey || e.ctrlKey) return key === 'f' && !e.altKey && !e.shiftKey ? 'search' : null
  if (e.altKey || e.shiftKey) return null
  if (key === 'n') return 'new'
  if (key === '/') return 'search'
  if (key === 't') return 'today'
  if (key === 'w') return 'week'
  if (key === 'arrowleft') return 'prev'
  if (key === 'arrowright') return 'next'
  if (key === 'escape') return 'close'
  if (/^[1-5]$/.test(key)) return Number(key) - 1
  return null
}
