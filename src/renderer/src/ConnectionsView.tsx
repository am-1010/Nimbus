import { useState } from 'react'
import type { CSSProperties, FC } from 'react'
import type { Connection, Provider } from '../../shared/types'
import { eyebrow, t } from './theme'

/** The services the app can connect to, in the order they're offered. */
const PROVIDERS: { provider: Provider; name: string; blurb: string; status: string }[] = [
  {
    provider: 'google',
    name: 'Google Calendar',
    blurb:
      'Your Google calendars on your timelines, and your tasks in Google Calendar if you like.',
    status: 'Next'
  },
  {
    provider: 'apple',
    name: 'Apple Calendar',
    blurb: 'Your iCloud calendars, through an app-specific password.',
    status: 'Soon'
  },
  {
    provider: 'canvas',
    name: 'Canvas',
    blurb: 'Assignments as tasks on their due dates, and course events on your timelines.',
    status: 'Soon'
  }
]

const PROVIDER_NAMES: Record<Provider, string> = {
  google: 'Google Calendar',
  apple: 'Apple Calendar',
  canvas: 'Canvas',
  sample: 'Made-up events'
}

/** "Synced just now", "Synced 5 min ago", or the day and time for anything older. */
const syncedLabel = (connection: Connection, now = Date.now()): string => {
  if (connection.lastSyncedAt == null) return 'Not synced yet'
  const minutes = Math.floor((now - connection.lastSyncedAt) / 60_000)
  if (minutes < 1) return 'Synced just now'
  if (minutes < 60) return `Synced ${minutes} min ago`
  const when = new Date(connection.lastSyncedAt)
  return `Synced ${when.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
}

/** An error from the main process, without Electron's "Error invoking remote method …" prefix. */
const errorText = (err: unknown): string =>
  String(err instanceof Error ? err.message : err).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

const errorColor = '#d98b8b'

/** "12 assignments · 3 events": what a connection brought in. */
const countsLabel = (connection: Connection): string => {
  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
  const parts = [plural(connection.eventCount, 'event')]
  if (connection.provider === 'canvas') parts.unshift(plural(connection.taskCount, 'assignment'))
  return parts.join(' · ')
}

const card: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 14,
  padding: '13px 14px',
  borderRadius: 10,
  background: t.surface1
}

const smallButton: CSSProperties = {
  flex: 'none',
  border: 'none',
  borderRadius: 7,
  padding: '6px 12px',
  background: t.control,
  color: t.text2,
  fontFamily: t.serif,
  fontSize: 12.5,
  cursor: 'pointer'
}

/** The Connections page: connected calendars, and the ones that can be added. */
export const ConnectionsView: FC<{
  connections: Connection[]
  onRemove?: (id: string) => void
  /** Opens Google's sign-in in the browser; settles once connected and synced. */
  onConnectGoogle?: () => Promise<void>
  /** Signs in again after Google signed the app out. */
  onReconnect?: (id: string) => Promise<void>
  /** Stops a sign-in that is waiting for the browser. */
  onCancelSignIn?: () => void
  /** Fetches the latest events now. */
  onSync?: () => Promise<void>
  /** Checks and saves a Canvas calendar feed link, then syncs it. */
  onConnectCanvas?: (link: string) => Promise<void>
  /** Turns copying tasks to a Google account on or off. */
  onTasksInGoogle?: (id: string, on: boolean) => Promise<void>
  /** Only passed while developing. */
  onAddSample?: () => void
}> = ({
  connections,
  onRemove,
  onConnectGoogle,
  onReconnect,
  onCancelSignIn,
  onSync,
  onConnectCanvas,
  onTasksInGoogle,
  onAddSample
}) => {
  // What is running: a sign-in (waiting for the browser), a sync, or a Canvas link check.
  const [busy, setBusy] = useState<'sign-in' | 'sync' | 'canvas' | 'tasks' | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The Canvas feed link being pasted in, while its box is open.
  const [canvasLink, setCanvasLink] = useState<string | null>(null)

  const run = (
    kind: 'sign-in' | 'sync' | 'canvas' | 'tasks',
    action?: () => Promise<void>,
    onDone?: () => void
  ): void => {
    if (!action) return
    setBusy(kind)
    setError(null)
    action()
      .then(onDone)
      .catch((err) => {
        const message = errorText(err)
        if (message !== 'Sign-in cancelled.') setError(message)
      })
      .finally(() => setBusy(null))
  }

  return (
    <div style={{ maxWidth: 560 }}>
      <div style={{ fontSize: 14.5, color: t.text4, lineHeight: 1.55, marginBottom: 22 }}>
        Bring your calendars and Canvas into the app. Their events show on your Today and Week
        timelines, next to your tasks.
      </div>

      {busy === 'sign-in' && (
        <div style={{ ...card, marginBottom: 22 }}>
          <div style={{ flex: 1, minWidth: 0, fontSize: 13.5, color: t.text3 }}>
            Finish signing in to Google in your browser. This page updates once you&apos;re done.
          </div>
          <button onClick={onCancelSignIn} style={smallButton}>
            Cancel
          </button>
        </div>
      )}

      {error && (
        <div style={{ marginBottom: 22, fontSize: 13.5, color: errorColor, lineHeight: 1.5 }}>
          {error}
        </div>
      )}

      {connections.length > 0 && (
        <>
          <div style={{ ...eyebrow, marginBottom: 8 }}>Connected</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 22 }}>
            {connections.map((connection) => {
              const isGoogle = connection.provider === 'google'
              return (
                <div key={connection.id} style={card}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 15, color: t.text2 }}>{connection.name}</div>
                    <div style={{ marginTop: 5, font: `400 11px ${t.mono}`, color: t.text4 }}>
                      {PROVIDER_NAMES[connection.provider]} · {countsLabel(connection)} ·{' '}
                      {syncedLabel(connection)}
                    </div>
                    {connection.lastError && (
                      <div style={{ marginTop: 5, fontSize: 13, color: errorColor }}>
                        Last sync failed: {connection.lastError}
                      </div>
                    )}
                    {isGoogle && onTasksInGoogle && (
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 7,
                          marginTop: 10,
                          fontSize: 13,
                          color: t.text3,
                          cursor: busy ? 'default' : 'pointer'
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={connection.tasksInGoogle}
                          disabled={busy != null}
                          onChange={(e) => {
                            const on = e.target.checked
                            run('tasks', () => onTasksInGoogle(connection.id, on))
                          }}
                          style={{ margin: 0, accentColor: t.markerActive }}
                        />
                        {busy === 'tasks'
                          ? 'Updating Google Calendar...'
                          : 'Show my tasks in Google'}
                      </label>
                    )}
                    {isGoogle && connection.tasksInGoogle && (
                      <div style={{ marginTop: 4, fontSize: 12, color: t.text4, lineHeight: 1.5 }}>
                        Tasks with a time go to a calendar called “Productivity App”. Move or rename
                        them there and the app follows. Turning this off deletes that calendar.
                      </div>
                    )}
                  </div>
                  {isGoogle && connection.lastError && onReconnect && (
                    <button
                      disabled={busy != null}
                      onClick={() => run('sign-in', () => onReconnect(connection.id))}
                      style={{ ...smallButton, opacity: busy ? 0.5 : 1 }}
                    >
                      Reconnect
                    </button>
                  )}
                  {(isGoogle || connection.provider === 'canvas') && onSync && (
                    <button
                      disabled={busy != null}
                      onClick={() => run('sync', onSync)}
                      style={{ ...smallButton, opacity: busy ? 0.5 : 1 }}
                    >
                      {busy === 'sync' ? 'Syncing…' : 'Sync now'}
                    </button>
                  )}
                  <button
                    onClick={() => onRemove?.(connection.id)}
                    title={
                      isGoogle
                        ? connection.tasksInGoogle
                          ? 'Removes it from this app, deletes the "Productivity App" calendar from Google, and signs the app out of Google. Your other Google calendars don’t change'
                          : 'Removes it from this app and signs the app out of Google. nothing changes in your Google calendar.'
                        : connection.provider === 'canvas'
                          ? 'Removes it and its unfinished assignments from this app. Finished ones stay in Done. Nothing changes in Canvas.'
                          : 'Removes it from this app. Nothing changes in the calendar itself.'
                    }
                    style={smallButton}
                  >
                    Remove
                  </button>
                </div>
              )
            })}
          </div>
        </>
      )}

      <div style={{ ...eyebrow, marginBottom: 8 }}>Add a connection</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {PROVIDERS.map(({ provider, name, blurb, status }) => (
          <div key={provider} style={card}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 15, color: t.text2 }}>{name}</div>
              <div style={{ marginTop: 4, fontSize: 13, color: t.text4 }}>{blurb}</div>
            </div>
            {provider === 'google' && onConnectGoogle ? (
              <button
                disabled={busy != null}
                onClick={() => run('sign-in', onConnectGoogle)}
                style={{ ...smallButton, opacity: busy ? 0.5 : 1 }}
              >
                Connect
              </button>
            ) : provider === 'canvas' && onConnectCanvas ? (
              canvasLink == null && (
                <button
                  disabled={busy != null}
                  onClick={() => setCanvasLink('')}
                  style={{ ...smallButton, opacity: busy ? 0.5 : 1 }}
                >
                  Connect
                </button>
              )
            ) : (
              <div style={{ ...eyebrow, flex: 'none', color: t.text6 }}>{status}</div>
            )}
          </div>
        ))}
      </div>

      {canvasLink != null && onConnectCanvas && (
        <div style={{ ...card, display: 'block', marginTop: 6 }}>
          <div style={{ fontSize: 13.5, color: t.text3, lineHeight: 1.55 }}>
            In Canvas, open <b>Calendar</b>, then click <b>Calendar Feed</b> at the bottom right and
            copy the link. Paste it here. It works like a password, so the app keeps it encrypted on
            this Mac. Don&apos;t share it anywhere else.
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <input
              autoFocus
              value={canvasLink}
              onChange={(e) => setCanvasLink(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canvasLink.trim() && busy == null)
                  run(
                    'canvas',
                    () => onConnectCanvas(canvasLink),
                    () => setCanvasLink(null)
                  )
              }}
              placeholder="https://…/feeds/calendars/user_….ics"
              aria-label="Canvas calendar feed link"
              spellCheck={false}
              autoComplete="off"
              style={{
                flex: 1,
                minWidth: 0,
                padding: '7px 10px',
                border: 'none',
                borderRadius: 7,
                background: t.control,
                color: t.text2,
                font: `400 12px ${t.mono}`,
                outline: 'none'
              }}
            />
            <button
              disabled={busy != null || !canvasLink.trim()}
              onClick={() =>
                run(
                  'canvas',
                  () => onConnectCanvas(canvasLink),
                  () => setCanvasLink(null)
                )
              }
              style={{ ...smallButton, opacity: busy || !canvasLink.trim() ? 0.5 : 1 }}
            >
              {busy === 'canvas' ? 'Checking…' : 'Connect'}
            </button>
            <button
              disabled={busy === 'canvas'}
              onClick={() => {
                setCanvasLink(null)
                setError(null)
              }}
              style={smallButton}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {onAddSample && (
        <div style={{ marginTop: 26 }}>
          <div style={{ ...eyebrow, marginBottom: 8 }}>While developing</div>
          <div style={card}>
            <div style={{ flex: 1, minWidth: 0, fontSize: 13, color: t.text4 }}>
              Adds made-up lectures, labs and plans around this week, to see how events look. Remove
              it above when you&apos;re done.
            </div>
            <button onClick={onAddSample} style={smallButton}>
              Add sample calendar
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
