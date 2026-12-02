import { createHash, randomBytes } from 'crypto'
import { createServer } from 'http'
import type { SyncedEvent } from './eventStore'

// Talks to Google: signing in, and reading calendars and events. Kept free of
// Electron so it can be tested; connections.ts wires it into the app.

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const API = 'https://www.googleapis.com/calendar/v3'

/**
 * See the list of calendars and their events, and make the app's own calendar
 * (where tasks go), which is the only one it changes.
 */
export const SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.app.created'
]

/** How long the browser sign-in may take before the app stops waiting. */
const SIGN_IN_TIMEOUT_MS = 5 * 60_000

export interface GoogleClient {
  clientId: string
  clientSecret: string
}

/** What a connection's last error says when Google signed the app out. */
export const SIGNED_OUT = 'Google signed the app out. Reconnect to keep syncing.'

/** Google refused the saved sign-in (it expired or access was taken away). Signing in again fixes it */
export class SignedOutError extends Error {
  constructor() {
    super(SIGNED_OUT)
  }
}

/** The calendar or event isn't in Google any more (deleted there). */
export class NotFoundError extends Error {
  constructor() {
    super('That calendar or event is no longer in Google Calendar.')
  }
}

/** The person closed the sign-in, or started another one. */
export class SignInCancelledError extends Error {
  constructor() {
    super('Sign-in cancelled.')
  }
}

const base64url = (bytes: Buffer): string => bytes.toString('base64url')

/**
 * A PKCE pair. The challenge goes to Google with the sign-in, the verifier only
 * with the code exchange, so a code caught on the way back is useless to anyone else.
 */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

/** The Google page the browser opens to sign in. */
export function authUrl(
  clientId: string,
  redirectUri: string,
  challenge: string,
  state: string
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    // A refresh token, so the app keeps access after this sign-in.
    access_type: 'offline',
    prompt: 'consent'
  })
  return `${AUTH_URL}?${params}`
}

const page = (message: string): string =>
  `<!doctype html><meta charset="utf-8"><title>Productivity App</title>
<body style="font:16px -apple-system,sans-serif;background:#0b0b0b;color:#ddd;display:grid;place-items:center;height:90vh">
<p>${message}</p></body>`

/** A sign-in in progress. `cancel` stops it; `done` settles once it ends either way. */
export interface PendingSignIn {
  done: Promise<{ refreshToken: string }>
  cancel: () => void
}

/**
 * Signs in through the browser. A tiny web server on this Mac (127.0.0.1 only)
 * waits for Google to send the browser back with a code, which is then swapped
 * for a refresh token.
 */
export function signIn(client: GoogleClient, openBrowser: (url: string) => void): PendingSignIn {
  const { verifier, challenge } = pkcePair()
  const state = base64url(randomBytes(16))
  const server = createServer()
  let cancel = (): void => {}

  const code = new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
    const timer = setTimeout(
      () => finish(new Error('Sign-in timed out. Try again.')),
      SIGN_IN_TIMEOUT_MS
    )
    let redirectUri = ''
    const finish = (error?: Error, value?: string): void => {
      clearTimeout(timer)
      server.close()
      if (error) reject(error)
      else resolve({ code: value!, redirectUri })
    }
    cancel = () => finish(new SignInCancelledError())

    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', redirectUri)
      if (url.pathname !== '/') {
        res.writeHead(404).end()
        return
      }
      const send = (message: string): void => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page(message))
      }
      if (url.searchParams.get('state') !== state) {
        send('This sign-in link is out of date. Go back to the app and try again.')
        return
      }
      const error = url.searchParams.get('error')
      const value = url.searchParams.get('code')
      if (error || !value) {
        send('Sign-in was cancelled. You can close this tab.')
        finish(
          error === 'access_denied'
            ? new SignInCancelledError()
            : new Error(`Google said: ${error}`)
        )
        return
      }
      send('Signed in. You can close this tab and go back to Productivity App.')
      finish(undefined, value)
    })
    server.on('error', (err) => finish(err))
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string')
        return finish(new Error('Could not start sign-in.'))
      redirectUri = `http://127.0.0.1:${address.port}`
      openBrowser(authUrl(client.clientId, redirectUri, challenge, state))
    })
  })

  const done = code.then(async ({ code, redirectUri }) => {
    const token = await postToken({
      code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier
    })
    // Google lets people untick permissions on its page; both are needed.
    const granted = String(token.scope ?? '').split(' ')
    if (!SCOPES.every((scope) => granted.includes(scope))) {
      throw new Error(
        'Google didn’t give access to your calendars. Connect again and tick every box.'
      )
    }
    if (!token.refresh_token) throw new Error('Google didn’t send a refresh token. Try again.')
    return { refreshToken: String(token.refresh_token) }
  })
  return { done, cancel: () => cancel() }
}

async function postToken(form: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form)
  })
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (body.error === 'invalid_grant') throw new SignedOutError()
  if (!res.ok) throw new Error(`Google sign-in failed (${body.error ?? res.status}).`)
  return body
}

/** A short-lived access token from the saved refresh token. */
export async function accessToken(client: GoogleClient, refreshToken: string): Promise<string> {
  const token = await postToken({
    refresh_token: refreshToken,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    grant_type: 'refresh_token'
  })
  return String(token.access_token)
}

/** Tells Google to forget the app's access. Best effort: the app forgets the token either way. */
export async function revoke(refreshToken: string): Promise<void> {
  await fetch(REVOKE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken })
  }).catch(() => undefined)
}

async function get<T>(token: string, path: string, query: Record<string, string>): Promise<T> {
  const res = await fetch(`${API}${path}?${new URLSearchParams(query)}`, {
    headers: { Authorization: `Bearer ${token}` }
  })
  if (res.status === 401) throw new SignedOutError()
  if (res.status === 404 || res.status === 410) throw new NotFoundError()
  if (!res.ok) throw new Error(`Google Calendar answered ${res.status}.`)
  return (await res.json()) as T
}

/** Creates, changes or deletes something in Google. DELETE answers with no body. */
async function send<T>(
  token: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown
): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  })
  if (res.status === 401) throw new SignedOutError()
  if (res.status === 404 || res.status === 410) throw new NotFoundError()
  if (!res.ok) throw new Error(`Google Calendar answered ${res.status}.`)
  return (method === 'DELETE' ? undefined : await res.json()) as T
}

/** Every page of a Google list, one after another. */
async function getAll<T>(token: string, path: string, query: Record<string, string>): Promise<T[]> {
  const items: T[] = []
  let pageToken: string | undefined
  do {
    const page = await get<{ items?: T[]; nextPageToken?: string }>(token, path, {
      ...query,
      ...(pageToken ? { pageToken } : {})
    })
    items.push(...(page.items ?? []))
    pageToken = page.nextPageToken
  } while (pageToken)
  return items
}

export interface GoogleCalendar {
  id: string
  summary?: string
  primary?: boolean
  /** Ticked in Google Calendar's own list. */
  selected?: boolean
  hidden?: boolean
}

/** The calendars ticked in Google Calendar, so the app shows what Google shows. */
export async function listCalendars(token: string): Promise<GoogleCalendar[]> {
  const calendars = await getAll<GoogleCalendar>(token, '/users/me/calendarList', {})
  return calendars.filter((c) => c.primary || (c.selected && !c.hidden))
}

export interface GoogleEvent {
  id: string
  etag?: string
  /** The id the event had where it came from, such as a Canvas feed Google is subscribed to. */
  iCalUID?: string
  status?: string
  summary?: string
  location?: string
  description?: string
  start?: { dateTime?: string; date?: string }
  end?: { dateTime?: string; date?: string }
  attendees?: { self?: boolean; responseStatus?: string }[]
  /** Notes only this app sees. Events it makes keep their task's id here. */
  extendedProperties?: { private?: Record<string, string> }
}

/** A Google event as the event store takes it. Undefined for ones not to show. */
export function toSyncedEvent(calendarId: string, e: GoogleEvent): SyncedEvent | undefined {
  if (e.status === 'cancelled') return undefined
  if (e.attendees?.some((a) => a.self && a.responseStatus === 'declined')) return undefined
  const base = {
    calendarId,
    externalId: e.id,
    etag: e.etag,
    title: e.summary?.trim() || '(No title)',
    location: e.location || undefined,
    notes: e.description || undefined
  }
  if (e.start?.dateTime && e.end?.dateTime) {
    return {
      ...base,
      startMs: Date.parse(e.start.dateTime),
      endMs: Date.parse(e.end.dateTime)
    }
  }
  if (e.start?.date && e.end?.date) return { ...base, startDay: e.start.date, endDay: e.end.date }
  return undefined
}

/**
 * The events of one calendar between `from` and `to`, with repeating events
 * expaneded. Events whose iCalUID is in `skip` are left out: copies of what the
 * app already has from elsewhere, such as a Canvas feed subscribed in Google.
 */
export async function listEvents(
  token: string,
  calendarId: string,
  from: Date,
  to: Date,
  skip: Set<string> = new Set()
): Promise<SyncedEvent[]> {
  const items = await getAll<GoogleEvent>(
    token,
    `/calendars/${encodeURIComponent(calendarId)}/events`,
    {
      singleEvents: 'true',
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      maxResults: '2500'
    }
  )
  return items.flatMap((e) =>
    e.iCalUID && skip.has(e.iCalUID) ? [] : (toSyncedEvent(calendarId, e) ?? [])
  )
}

/** A task with a day and a start time, the kind that goes to Google. */
export interface TimedTask {
  id: string
  title: string
  notes?: string
  /** 'YYYY-MM-DD' local day. */
  day: string
  /** Minutes from that day's midnight. The end may pass 1440; without one it lasts 30 minutes. */
  start: number
  end?: number
}

/** What is sent to Google for a task's event. */
export interface EventBody {
  summary: string
  description: string
  start: { dateTime: string; timeZone: string }
  end: { dateTime: string; timeZone: string }
  extendedProperties: { private: { taskId: string } }
}

/** Matches the task form, which makes a task without an end 30 minutes long. */
const DEFAULT_MINUTES = 30

/** The local time `minutes` after midnight on `day`. Past 1440 rolls into the next day. */
function localTime(day: string, minutes: number): Date {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d, 0, minutes)
}

/** A Date's local day as 'YYYY-MM-DD'. */
function dayOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** A task as a Google event, in `timeZone` (such as 'America/New_York'). */
export function toEventBody(task: TimedTask, timeZone: string): EventBody {
  const end = task.end ?? task.start + DEFAULT_MINUTES
  return {
    summary: task.title,
    description: task.notes ?? '',
    start: { dateTime: localTime(task.day, task.start).toISOString(), timeZone },
    end: { dateTime: localTime(task.day, end).toISOString(), timeZone },
    extendedProperties: { private: { taskId: task.id } }
  }
}

/** Where an event edited in Google now sits, in local time. All-day ones keep only their day. */
export interface EventPlace {
  title: string
  day: string
  start?: number
  end?: number
}

/** An event from the app's calendar as a task's title and place. Undefined for a deleted one. */
export function toEventPlace(e: GoogleEvent): EventPlace | undefined {
  if (e.status === 'cancelled') return undefined
  const title = e.summary?.trim() || '(No title)'
  if (e.start?.dateTime && e.end?.dateTime) {
    const start = new Date(e.start.dateTime)
    const end = new Date(e.end.dateTime)
    const day = dayOf(start)
    // Whole days between the start's day and the end's, so an end after midnight passes 1440.
    const days = Math.round(
      (localTime(dayOf(end), 0).getTime() - localTime(day, 0).getTime()) / 86_400_000
    )
    return {
      title,
      day,
      start: start.getHours() * 60 + start.getMinutes(),
      end: days * 1440 + end.getHours() * 60 + end.getMinutes()
    }
  }
  if (e.start?.date) return { title, day: e.start.date }
  return undefined
}

const eventsPath = (calendarId: string): string =>
  `/calendars/${encodeURIComponent(calendarId)}/events`

/** Makes the app's own calendar and returns its id. */
export async function createCalendar(
  token: string,
  summary: string,
  timeZone: string
): Promise<string> {
  const calendar = await send<{ id: string }>(token, 'POST', '/calendars', { summary, timeZone })
  return calendar.id
}

/** Deletes a calendar the app made, with its events. One already gone counts as deleted. */
export async function deleteCalendar(token: string, calendarId: string): Promise<void> {
  try {
    await send(token, 'DELETE', `/calendars/${encodeURIComponent(calendarId)}`)
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err
  }
}

/** Adds an event and returns its id and etag, which the apps keeps to spot changes made in Google. */
export async function insertEvent(
  token: string,
  calendarId: string,
  body: EventBody
): Promise<{ id: string; etag?: string }> {
  return send<GoogleEvent>(token, 'POST', eventsPath(calendarId), body)
}

/** Changes an event and returns its new etag. */
export async function patchEvent(
  token: string,
  calendarId: string,
  eventId: string,
  body: EventBody
): Promise<string | undefined> {
  const event = await send<GoogleEvent>(
    token,
    'PATCH',
    `${eventsPath(calendarId)}/${encodeURIComponent(eventId)}`,
    body
  )
  return event.etag
}

/** Deletes an event.One already gone counts as deleted. */
export async function deleteEvent(
  token: string,
  calendarId: string,
  eventId: string
): Promise<void> {
  try {
    await send(token, 'DELETE', `${eventsPath(calendarId)}/${encodeURIComponent(eventId)}`)
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err
  }
}

/** Event event in the app's alendar, deleted ones too (with status 'cancelled'). */
export async function listAppEvents(token: string, calendarId: string): Promise<GoogleEvent[]> {
  return getAll<GoogleEvent>(token, eventsPath(calendarId), {
    showDeleted: 'true',
    maxResults: '2500'
  })
}
