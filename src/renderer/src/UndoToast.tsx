import type { FC } from 'react'
import { t } from './theme'

/** The bar at the bottom of the window that offers to undo the last change. */
export const UndoToast: FC<{ label: string; onUndo: () => void; onClose: () => void }> = ({
  label,
  onUndo,
  onClose
}) => (
  <div
    role="status"
    style={{
      position: 'fixed',
      left: '50%',
      bottom: 22,
      transform: 'translateX(-50%)',
      zIndex: 50,
      display: 'flex',
      alignItems: 'center',
      gap: 14,
      maxWidth: 'min(520px, calc(100vw - 40px))',
      padding: '9px 10px 9px 16px',
      borderRadius: 10,
      background: '#1c1c1c',
      boxShadow: '0 8px 30px rgba(0,0,0,.5), inset 0 0 0 1px rgba(255,255,255,.06)',
      fontFamily: t.serif,
      fontSize: 13.5,
      color: t.text2
    }}
  >
    <span
      style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
    >
      {label}
    </span>
    <button
      onClick={onUndo}
      style={{
        flex: 'none',
        border: 'none',
        borderRadius: 7,
        padding: '5px 11px',
        background: t.control,
        color: t.textMax,
        fontFamily: t.serif,
        fontSize: 13,
        cursor: 'pointer'
      }}
    >
      Undo <span style={{ font: `400 10.5px ${t.mono}`, color: t.text4 }}>⌘Z</span>
    </button>
    <button
      onClick={onClose}
      aria-label="Dismiss"
      style={{
        flex: 'none',
        border: 'none',
        background: 'transparent',
        color: t.text5,
        fontSize: 15,
        cursor: 'pointer',
        padding: '0 4px'
      }}
    >
      x
    </button>
  </div>
)
