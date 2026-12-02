import { BrowserWindow, app, safeStorage, shell } from 'electron'
import type { Connection } from '../shared/types'
import * as canvas from './canvas'
import { eventStore, pushStore } from './db'
import * as google from './google'
import { fingerprint } from './pushStore'
import { planPull, planPush } from './taskSync'

// Connecting, syncing and removing calendars. The Google sign-in is kept
// encrypted by macOS (safeStorage) and never leaves the main process.

/** How far back and ahead events are copied from Google. */
const PAST_DAYS = 60
const FUTURE_DAYS = 365

function client(): google.GoogleClient {
  const clientId = import.meta.env.MAIN_VITE_GOOGLE_CLIENT_ID
  const clientSecret = import.meta.env.MAIN_VITE_GOOGLE_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    throw new Error('Google isn’t set up: the client ID or secret is missing from .env.')
  }
  return { clientId, clientSecret }
}

const encrypt = (token: string): Buffer => safeStorage.encryptString(token)

/** Local calendar day as 'YYYY-MM-DD', `plus` days from today. */
const today = (plus = 0): string => {
  const d = new Date()
  d.setDate(d.getDate() + plus)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The name of the calendar the app makes in Google for tasks. */
const APP_CALENDAR = 'Productivity App'
/** How soon after a task changes in the app it is sent to Google. */
const PUSH_DELAY_MS = 2000

const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

/**
 * Runs `work` for one connection after any work already running for it, so a
 * sync and a push never change the same events at once.
 */
const queues = new Map<string, Promise<void>>()
function queued(id: string, work: () => Promise<void>): Promise<void> {
  const next = (queues.get(id) ?? Promise.resolve()).then(work)
  const settled = next.catch(() => undefined)
  queues.set(id, settled)
  void settled.then(() => {
    if (queues.get(id) === settled) queues.delete(id)
  })
  return next
}

/** The saved refresh token. A missing or unreadable one counts as signed out. */
function refreshTokenOf(id: string): string {
  const secret = eventStore.getSecret(id)
  if (!secret) throw new google.SignedOutError()
  try {
    return safeStorage.decryptString(secret)
  } catch {
    throw new google.SignedOutError()
  }
}

let pending: google.PendingSignIn | undefined

/** Signs in through the browser and returns the refresh token. Only one sign-in runs at a time. */
async function signInWithBrowser(): Promise<string> {
  pending?.cancel()
  const current = google.signIn(client(), (url) => void shell.openExternal(url))
  pending = current
  try {
    return (await current.done).refreshToken
  } finally {
    if (pending === current) pending = undefined
    // Back to the app from the browser.
    app.focus({ steal: true })
    BrowserWindow.getAllWindows()[0]?.show()
  }
}

/** Stops a sign-in that is waiting for the browser. */
export function cancelGoogleSignIn(): void {
  pending?.cancel()
}

/** The account a refresh token belongs to: its main calendar's id, which is its email address. */
async function accountOf(refreshToken: string): Promise<string> {
  const token = await google.accessToken(client(), refreshToken)
  const calendars = await google.listCalendars(token)
  return calendars.find((c) => c.primary)?.id ?? 'Google Calendar'
}

/** The app's calendar in this Google account, made the first time it's needed. */
async function appCalendarOf(id: string, token: string): Promise<string> {
  const { appCalendarId } = eventStore.getSettings(id)
  if (appCalendarId) return appCalendarId
  const calendarId = await google.createCalendar(token, APP_CALENDAR, timeZone())
  eventStore.updateSettings(id, { appCalendarId: calendarId })
  return calendarId
}

/**
 * Copies open tasks with a time to the app's calendar in Google. With `pull`,
 * first brings in edits made to those events in Google. Each change is saved as
 * soon as Google accepts it, so a failure halfway loses nothing.
 */
async function pushTasks(id: string, token: string, pull: boolean): Promise<void> {
  let calendarId = await appCalendarOf(id, token)
  const from = today(-PAST_DAYS)
  const to = today(FUTURE_DAYS)

  if (pull) {
    let events: google.GoogleEvent[] = []
    try {
      events = await google.listAppEvents(token, calendarId)
    } catch (err) {
      if (!(err instanceof google.NotFoundError)) throw err
      // The calendar was deleted in Google. Make a new one; with no events found,
      // every task is sent again.
      eventStore.updateSettings(id, { appCalendarId: undefined })
      calendarId = await appCalendarOf(id, token)
    }
    const tasks = new Map(pushStore.timedTasks(from, to).map((t) => [t.id, t]))
    const { moves, forget } = planPull(pushStore.links(id), events, tasks)
    for (const move of moves) {
      pushStore.placeTask(move.taskId, move.place)
      pushStore.saveLink(id, move.link)
    }
    for (const taskId of forget) pushStore.removeLink(taskId)
  }

  const { insert, patch, remove } = planPush(pushStore.timedTasks(from, to), pushStore.links(id))
  const send = async (task: google.TimedTask): Promise<void> => {
    const event = await google.insertEvent(token, calendarId, google.toEventBody(task, timeZone()))
    pushStore.saveLink(id, {
      taskId: task.id,
      eventId: event.id,
      etag: event.etag,
      fingerprint: fingerprint(task)
    })
  }
  for (const task of insert) await send(task)
  for (const { task, link } of patch) {
    try {
      const etag = await google.patchEvent(
        token,
        calendarId,
        link.eventId,
        google.toEventBody(task, timeZone())
      )
      pushStore.saveLink(id, { ...link, etag, fingerprint: fingerprint(task) })
    } catch (err) {
      if (!(err instanceof google.NotFoundError)) throw err
      await send(task)
    }
  }
  for (const link of remove) {
    await google.deleteEvent(token, calendarId, link.eventId)
    pushStore.removeLink(link.taskId)
  }
}

/** Copies one Google connection's events into the app. Failures are saved for the Connections page. */
function syncGoogle(id: string): Promise<void> {
  return queued(id, () => syncGoogleNow(id))
}

async function syncGoogleNow(id: string): Promise<void> {
  try {
    const token = await google.accessToken(client(), refreshTokenOf(id))
    const settings = eventStore.getSettings(id)
    // the app's own calendar holds copies of tasks, which the app already shows
    const calendars = (await google.listCalendars(token)).filter(
      (c) => c.id !== settings.appCalendarId
    )
    const from = new Date()
    from.setDate(from.getDate() - PAST_DAYS)
    const to = new Date()
    to.setDate(to.getDate() + FUTURE_DAYS)
    // Canvas items that Google also has, because the Canvas feed is subscribed
    // in Google calendar too. The app already shows them for Canvas.
    const fromCanvas = eventStore.externalIdsOf('canvas')
    // Everything is fetched before anything is saved, so a failure halfway changes nothing.
    const events = await Promise.all(
      calendars.map((c) => google.listEvents(token, c.id, from, to, fromCanvas))
    )
    calendars.forEach((c, i) => eventStore.syncEvents(id, c.id, events[i]))
    eventStore.keepCalendars(
      id,
      calendars.map((c) => c.id)
    )
    if (settings.tasksInGoogle) await pushTasks(id, token, true)
  } catch (err) {
    eventStore.setSyncError(id, err instanceof Error ? err.message : String(err))
  }
}

/** Signs in to a Google account and syncs it. Signing in to one already connected refreshes it. */
export async function connectGoogle(): Promise<void> {
  const refreshToken = await signInWithBrowser()
  const name = await accountOf(refreshToken)
  const existing = eventStore
    .listConnections()
    .find((c) => c.provider === 'google' && c.name === name)
  const id =
    existing?.id ??
    eventStore.addConnection({ provider: 'google', name, secret: encrypt(refreshToken) })
  if (existing) eventStore.setSecret(id, encrypt(refreshToken))
  await syncGoogle(id)
}

/** Signs in again after Google signed the app out, keeping the connection and its events. */
export async function reconnectGoogle(id: string): Promise<void> {
  const connection = eventStore.listConnections().find((c) => c.id === id)
  if (!connection) return
  const refreshToken = await signInWithBrowser()
  const name = await accountOf(refreshToken)
  if (name !== connection.name) {
    throw new Error(
      `That was ${name}. Sign in as ${connection.name}, or connect it as a new calendar.`
    )
  }
  eventStore.setSecret(id, encrypt(refreshToken))
  await syncGoogle(id)
}

let pushTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Called after a task is added, changed, ticked or deleted in the app. Sends
 * the change to Google a moment later, so several quick changes go together.
 */
export function tasksChanged(): void {
  clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    for (const c of eventStore.listConnections()) {
      if (c.provider !== 'google' || !c.tasksInGoogle) continue
      void queued(c.id, async () => {
        try {
          await pushTasks(c.id, await google.accessToken(client(), refreshTokenOf(c.id)), false)
        } catch (err) {
          eventStore.setSyncError(c.id, err instanceof Error ? err.message : String(err))
        }
      })
    }
  }, PUSH_DELAY_MS)
}

/** Deletes the app's calendar from Google and forgets its events. */
async function stopTasksInGoogle(id: string): Promise<void> {
  const { appCalendarId } = eventStore.getSettings(id)
  eventStore.updateSettings(id, { tasksInGoogle: false, appCalendarId: undefined })
  pushStore.removeLinks(id)
  if (!appCalendarId) return
  try {
    await google.deleteCalendar(
      await google.accessToken(client(), refreshTokenOf(id)),
      appCalendarId
    )
  } catch {
    // Signed out: the calendar stays in Google, and can be deleted there
  }
}

/**
 * Turns copying tasks to this Google account on or off. Only one account has it
 * on, so turning it on turns it off for the others. Turning it off deletes the
 * app's calendar from Google; the tasks in the app stay as they are.
 */
export async function setTasksInGoogle(id: string, on: boolean): Promise<void> {
  if (!on) return queued(id, () => stopTasksInGoogle(id))
  for (const c of eventStore.listConnections()) {
    if (c.id !== id && c.tasksInGoogle) await queued(c.id, () => stopTasksInGoogle(c.id))
  }
  eventStore.updateSettings(id, { tasksInGoogle: true })
  await syncGoogle(id)
}

/** Copies one Canvas feed into the app. Failures are saved for the Connections page. */
async function syncCanvas(id: string): Promise<void> {
  try {
    const secret = eventStore.getSecret(id)
    if (!secret) throw new Error('The feed link is missing. Remove Canvas and connect it again.')
    const feed = await canvas.fetchFeed(new URL(safeStorage.decryptString(secret)))
    const { tasks, events } = canvas.fromFeed(feed)
    eventStore.syncTasks(id, tasks, today())
    eventStore.syncEvents(id, 'canvas', events)
  } catch (err) {
    eventStore.setSyncError(id, err instanceof Error ? err.message : String(err))
  }
}

/**
 * Connects a Canvas calendar feed and syncs it. The link is checked first, so a
 * wrong one is turned down rather than saved. It works like a password, so it is
 * kept encrypted. Connecting the same school again replaces its link.
 */
export async function connectCanvas(link: string): Promise<void> {
  const url = canvas.feedUrl(link)
  await canvas.fetchFeed(url)
  const name = url.hostname
  const existing = eventStore
    .listConnections()
    .find((c) => c.provider === 'canvas' && c.name === name)
  const secret = encrypt(url.href)
  const id = existing?.id ?? eventStore.addConnection({ provider: 'canvas', name, secret })
  if (existing) eventStore.setSecret(id, secret)
  await syncCanvas(id)
}

const syncers: Partial<Record<string, (id: string) => Promise<void>>> = {
  google: syncGoogle,
  canvas: syncCanvas
}

let running: Promise<void> | undefined

/** Syncs every connection that can sync. Calls made while one is running share it. */
export function syncAll(): Promise<void> {
  running ??= Promise.all(eventStore.listConnections().map((c) => syncers[c.provider]?.(c.id)))
    .then(() => undefined)
    .finally(() => {
      running = undefined
    })
  return running
}

/** The connections for the Connections page, marking Google accounts that need reconnecting. */
export function listConnections(): Connection[] {
  return eventStore.listConnections().map((c) => ({
    ...c,
    signedOut: c.provider === 'google' && c.lastError === google.SIGNED_OUT
  }))
}

/** Removes a connection and its events. For Google, also tells Google to forget the app's access. */
export async function removeConnection(id: string): Promise<void> {
  const connection = eventStore.listConnections().find((c) => c.id === id)
  if (connection?.provider === 'google') {
    if (connection.tasksInGoogle) await queued(id, () => stopTasksInGoogle(id))
    try {
      await google.revoke(refreshTokenOf(id))
    } catch {
      // Already signed out; nothing to revoke.
    }
  }
  eventStore.removeConnection(id)
}
