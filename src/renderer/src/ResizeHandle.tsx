import type { FC, PointerEvent } from 'react'

/** Strip along the bottom edge of a time block. Dragging it changes when the block ends. */
export const ResizeHandle: FC<{
  onPointerDown: (event: PointerEvent<HTMLElement>) => void
}> = ({ onPointerDown }) => (
  <div
    onPointerDown={(e) => {
      e.stopPropagation() // otherwise the whole block moves
      onPointerDown(e)
    }}
    style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 6, cursor: 'ns-resize' }}
  />
)
