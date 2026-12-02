import { describe, expect, it } from 'vitest'
import { shortcutFor, type Shortcut } from './keys'

const press = (
  key: string,
  mods: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}
): Shortcut | null =>
  shortcutFor({
    key,
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    altKey: !!mods.alt,
    shiftKey: !!mods.shift
  })

describe('shortcutFor', () => {
  it('maps the single keys', () => {
    expect(press('n')).toBe('new')
    expect(press('/')).toBe('search')
    expect(press('t')).toBe('today')
    expect(press('w')).toBe('week')
    expect(press('ArrowLeft')).toBe('prev')
    expect(press('ArrowRight')).toBe('next')
    expect(press('Escape')).toBe('close')
  })

  it('maps 1 to 5 to the tabs, first tab first', () => {
    expect(press('1')).toBe(0)
    expect(press('5')).toBe(4)
    expect(press('6')).toBeNull()
    expect(press('0')).toBeNull()
  })

  it('opens search with ⌘F or Ctrl+F', () => {
    expect(press('f', { meta: true })).toBe('search')
    expect(press('f', { ctrl: true })).toBe('search')
    expect(press('f')).toBeNull()
  })

  it('leaves other modified keys alone, so ⌘N and ⌘W still reach the system', () => {
    expect(press('n', { meta: true })).toBeNull()
    expect(press('w', { meta: true })).toBeNull()
    expect(press('N', { shift: true })).toBeNull()
    expect(press('t', { alt: true })).toBeNull()
    expect(press('f', { meta: true, shift: true })).toBeNull()
  })

  it('ignores every other key', () => {
    expect(press('F1')).toBeNull()
    expect(press('x')).toBeNull()
  })
})
