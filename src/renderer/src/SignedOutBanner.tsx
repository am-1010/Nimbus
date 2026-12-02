import { useState } from 'react'
import type { FC } from 'react'
import type { Connection } from '../../shared/types'
import { t } from './theme'

/**
 * A line across the top of the window while Google has signed the app out, so
 * it's noticed before calendars and tasks quietly stop syncing.
 */
export const SignedOutBanner: FC<{
  connections: Connection[]
  /** Signs in again; settles once done */
  onReconnect?: (id: string) => Promise<void>
}> = ({ connections, onReconnect }) => {
  const [busy, setBusy] = useState<string | null>(null)
  const signedOut = connections.filter((c) => c.signedOut)
  if (signedOut.length === 0) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '16px 34px 0' }}>
      {signedOut.map((connection) => (
        <div
          key={connection.id}
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '9px 10px 9px 14px',
            borderRadius: 9,
            background: 'rgba(217,139,139,.08)',
            boxShadow: 'inset 0 0 0 1px rgba(217,139,139,.25)',
            fontSize: 13.5,
            color: t.text2
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            Google signed the app out of <b style={{ fontWeight: 500 }}>{connection.name}</b>, so
            your calendar and tasks aren&apos;t syncing.
          </div>
          {onReconnect && (
            <button
              disabled={busy != null}
              onClick={() => {
                setBusy(connection.id)
                onReconnect(connection.id)
                  .catch((err) => console.error('Failed to reconnect', err))
                  .finally(() => setBusy(null))
              }}
              style={{
                flex: 'none',
                border: 'none',
                borderRadius: 7,
                padding: '6px 12px',
                background: t.control,
                color: t.textMax,
                fontFamily: t.serif,
                fontSize: 12.5,
                cursor: busy ? 'default' : 'pointer',
                opacity: busy && busy !== connection.id ? 0.5 : 1
              }}
            >
              {busy === connection.id ? 'Finish in your browser...' : 'Reconnect'}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
