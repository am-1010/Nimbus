import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventBody, GoogleEvent } from './google'

// Runs connections.ts against a database in memory and a pretend Google
// Calendar, to check the whole round trip of copying tasks to Google.

vi.mock('electron', () => ({
  app: { focus: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openExternal: vi.fn() },
  safeStorage: {
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString()
  }
}))

vi.mock('./db', async () => {
  const { default: Database } = await import('better-sqlite3')
  const { openTaskStore } = await import('./taskStore')
  const { openEventStore } = await import('./eventStore')
  const { openPushStore } = await import('./pushStore')
  const db = new Database(':memory:')
  const tasks = openTaskStore(db)
  return { tasks, eventStore: openEventStore(db), pushStore: openPushStore(db), db }
})

const { tasks, eventStore, db } = (await import('./db')) as unknown as {
  tasks: import('./taskStore').TaskStore
  eventStore: import('./eventStore').EventStore
  db: import('better-sqlite3').Database
}
const { listConnections, removeConnection, setTasksInGoogle, syncAll, tasksChanged } =
  await import('./connections')

/** A pretend Google Calendar: the main calendar, plus any the app makes. */
class FakeGoogle {
  calendars = new Map<string, Map<string, GoogleEvent>>([['me@example.com', new Map()]])
  /** Google refuses the saved sign-in, as when it expires after 7 days. */
  signedOut = false
  private next = 0

  events(calendarId: string): GoogleEvent[] {
    return [...(this.calendars.get(calendarId)?.values() ?? [])]
  }

  /** The app's calendar, if it has made one. */
  appCalendar(): string | undefined {
    return [...this.calendars.keys()].find((id) => id !== 'me@example.com')
  }

  /** Changes an event the way someone in Google Calendar would. */
  edit(calendarId: string, eventId: string, changes: Partial<GoogleEvent>): void {
    const events = this.calendars.get(calendarId)!
    events.set(eventId, { ...events.get(eventId)!, ...changes, etag: `"${++this.next}"` })
  }

  reply(url: URL, method: string, body?: unknown): { status: number; json?: unknown } {
    const path = url.pathname.replace('/calendar/v3', '')
    if (url.hostname === 'oauth2.googleapis.com') {
      if (this.signedOut) return { status: 400, json: { error: 'invalid_grant' } }
      return { status: 200, json: { access_token: 't' } }
    }
    if (path === '/users/me/calendarList') {
      const items = [...this.calendars.keys()].map((id) => ({
        id,
        primary: id === 'me@example.com',
        selected: true
      }))
      return { status: 200, json: { items } }
    }
    if (path === '/calendars' && method === 'POST') {
      const id = `app-${++this.next}@group.calendar.google.com`
      this.calendars.set(id, new Map())
      return { status: 200, json: { id } }
    }
    const match = path.match(/^\/calendars\/([^/]+)(?:\/events(?:\/([^/]+))?)?$/)
    if (!match) return { status: 400 }
    const calendarId = decodeURIComponent(match[1])
    const eventId = match[2] && decodeURIComponent(match[2])
    const events = this.calendars.get(calendarId)
    if (!events) return { status: 404 }
    if (!path.includes('/events')) {
      this.calendars.delete(calendarId)
      return { status: 204 }
    }
    if (method === 'GET') return { status: 200, json: { items: this.events(calendarId) } }
    if (method === 'POST') {
      const event = { ...(body as EventBody), id: `e${++this.next}`, etag: `"${this.next}"` }
      events.set(event.id, event)
      return { status: 200, json: event }
    }
    const existing = events.get(eventId!)
    if (!existing || existing.status === 'cancelled') return { status: 410 }
    if (method === 'PATCH') {
      const event = { ...existing, ...(body as EventBody), etag: `"${++this.next}"` }
      events.set(event.id, event)
      return { status: 200, json: event }
    }
    events.set(existing.id, { ...existing, status: 'cancelled' })
    return { status: 204 }
  }
}

let google: FakeGoogle
let connectionId: string

beforeEach(() => {
  vi.stubEnv('MAIN_VITE_GOOGLE_CLIENT_ID', 'id')
  vi.stubEnv('MAIN_VITE_GOOGLE_CLIENT_SECRET', 'secret')
  google = new FakeGoogle()
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const { status, json } = google.reply(new URL(input), init?.method ?? 'GET', body)
    return new Response(status === 204 ? null : JSON.stringify(json ?? {}), { status })
  })
  db.exec('DELETE FROM task; DELETE FROM task_event; DELETE FROM event; DELETE FROM connection')
  connectionId = eventStore.addConnection({
    provider: 'google',
    name: 'me@example.com',
    secret: Buffer.from('refresh')
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

/** A day this many days from today, as the app writes it. */
const dayFromNow = (plus: number): string => {
  const d = new Date()
  d.setDate(d.getDate() + plus)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const day = dayFromNow(2)
const all = (): ReturnType<typeof tasks.getTasksForDay> =>
  tasks.getTasksForRange(dayFromNow(-30), dayFromNow(30))
const titlesInGoogle = (): string[] =>
  google
    .events(google.appCalendar()!)
    .filter((e) => e.status !== 'cancelled')
    .map((e) => e.summary!)
    .sort()

describe('copying tasks to Google', () => {
  it('makes the app’s calendar and copies open tasks with a time, and only those', async () => {
    tasks.addTask({ title: 'Essay', day, start: 540, end: 600 })
    tasks.addTask({ title: 'No time', day })
    tasks.addTask({ title: 'Ticked', day, start: 700 })
    tasks.toggleTask(all().find((t) => t.title === 'Ticked')!.id)

    await setTasksInGoogle(connectionId, true)

    expect(titlesInGoogle()).toEqual(['Essay'])
    expect(eventStore.getSettings(connectionId)).toMatchObject({ tasksInGoogle: true })
    // The app's calendar isn't read back in as events, which would show each task twice.
    await syncAll()
    expect(eventStore.listConnections()[0]).toMatchObject({ eventCount: 0, lastError: undefined })
  })

  it('sends changes made in the app shortly after they happen', async () => {
    tasks.addTask({ title: 'Essay', day, start: 540, end: 600 })
    tasks.addTask({ title: 'Lab', day, start: 700, end: 760 })
    await setTasksInGoogle(connectionId, true)
    const [essay, lab] = all()

    vi.useFakeTimers()
    tasks.updateTask(essay.id, { title: 'Essay (final)', day, start: 600, end: 660 })
    tasksChanged()
    tasks.toggleTask(lab.id)
    tasksChanged()
    tasks.addTask({ title: 'New', day, start: 800 })
    tasksChanged()
    await vi.runAllTimersAsync()
    await syncAll()

    expect(titlesInGoogle()).toEqual(['Essay (final)', 'New'])
  })

  it('moves a task that was moved in Google, and drops the time of one deleted there', async () => {
    tasks.addTask({ title: 'Essay', day, start: 540, end: 600 })
    tasks.addTask({ title: 'Lab', day, start: 700, end: 760 })
    await setTasksInGoogle(connectionId, true)
    const calendar = google.appCalendar()!
    const [essay, lab] = google.events(calendar)
    const later = dayFromNow(3)
    const [y, m, d] = later.split('-').map(Number)

    google.edit(calendar, essay.id, {
      start: { dateTime: new Date(y, m - 1, d, 15).toISOString() },
      end: { dateTime: new Date(y, m - 1, d, 16).toISOString() }
    })
    google.edit(calendar, lab.id, { status: 'cancelled' })
    await syncAll()

    expect(all().map((t) => [t.title, t.day, t.start, t.end])).toEqual([
      ['Lab', day, undefined, undefined],
      ['Essay', later, 900, 960]
    ])
    expect(titlesInGoogle()).toEqual(['Essay'])
    // Nothing more to send: the app took Google's version.
    const etag = google.events(calendar).find((e) => e.id === essay.id)!.etag
    await syncAll()
    expect(google.events(calendar).find((e) => e.id === essay.id)!.etag).toBe(etag)
  })

  it('makes a new calendar if the app’s one was deleted in Google', async () => {
    tasks.addTask({ title: 'Essay', day, start: 540, end: 600 })
    await setTasksInGoogle(connectionId, true)
    google.calendars.delete(google.appCalendar()!)

    await syncAll()

    expect(titlesInGoogle()).toEqual(['Essay'])
    expect(eventStore.listConnections()[0].lastError).toBeUndefined()
  })

  it('turning it off, or removing the account, deletes the app’s calendar', async () => {
    tasks.addTask({ title: 'Essay', day, start: 540, end: 600 })
    await setTasksInGoogle(connectionId, true)

    await setTasksInGoogle(connectionId, false)
    expect(google.appCalendar()).toBeUndefined()
    expect(all()).toHaveLength(1)

    await setTasksInGoogle(connectionId, true)
    expect(google.appCalendar()).toBeDefined()
    await removeConnection(connectionId)
    expect(google.appCalendar()).toBeUndefined()
  })

  it('skips Canvas items that Google also has from a subscribed Canvas feed', async () => {
    const canvas = eventStore.addConnection({ provider: 'canvas', name: 'school.instructure.com' })
    const [y, m, d] = day.split('-').map(Number)
    const when = {
      start: { dateTime: new Date(y, m - 1, d, 9).toISOString() },
      end: { dateTime: new Date(y, m - 1, d, 10).toISOString() }
    }
    eventStore.syncEvents(canvas, 'canvas', [
      {
        calendarId: 'canvas',
        externalId: 'event-calendar-event-9',
        title: 'Office hours',
        startMs: Date.parse(when.start.dateTime),
        endMs: Date.parse(when.end.dateTime)
      }
    ])
    google.calendars.set(
      'feed@import.calendar.google.com',
      new Map([
        ['x1', { id: 'x1', iCalUID: 'event-calendar-event-9', summary: 'Office hours', ...when }],
        ['x2', { id: 'x2', iCalUID: 'mine', summary: 'Lunch', ...when }]
      ])
    )

    await syncAll()

    const row = eventStore.listConnections().find((c) => c.id === connectionId)!
    expect(row.eventCount).toBe(1)
  })

  it('marks a Google account that signed the app out, until it syncs again', async () => {
    google.signedOut = true
    await syncAll()
    expect(listConnections()[0]).toMatchObject({ signedOut: true })

    google.signedOut = false
    await syncAll()
    expect(listConnections()[0]).toMatchObject({ signedOut: false, lastError: undefined })
  })
})
