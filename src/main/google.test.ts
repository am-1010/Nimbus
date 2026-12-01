import { createHash } from 'crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NotFoundError,
  SCOPES,
  SignInCancelledError,
  SignedOutError,
  accessToken,
  authUrl,
  createCalendar,
  deleteEvent,
  insertEvent,
  listAppEvents,
  listEvents,
  pkcePair,
  signIn,
  toEventBody,
  toEventPlace,
  toSyncedEvent
} from './google'

const client = { clientId: 'client-id', clientSecret: 'client-secret' }
const realFetch = globalThis.fetch

/**
 * Answers requests to Google with `reply` and lets everything else (the app's
 * own sign-in page on 127.0.0.1) through. Records what was sent to Google.
 */
interface Call {
  url: string
  method: string
  body?: URLSearchParams
  /** A JSON body, parsed. */
  json?: unknown
}

function fakeGoogle(reply: (url: string, body?: URLSearchParams) => unknown, status = 200): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init)
    const body = init?.body instanceof URLSearchParams ? init.body : undefined
    const json = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ url, method: init?.method ?? 'GET', body, json })
    const text = status === 204 ? null : JSON.stringify(reply(url, body))
    return Promise.resolve(new Response(text, { status }))
  })
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pkcePair', () => {
  it('makes a challenge that is the SHA-256 of the verifier', () => {
    const { verifier, challenge } = pkcePair()
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'))
  })
})

describe('authUrl', () => {
  it('asks for both permissions, offline access, and the PKCE challenge', () => {
    const url = new URL(authUrl('id', 'http://127.0.0.1:5000', 'chal', 'st'))
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'id',
      redirect_uri: 'http://127.0.0.1:5000',
      scope: SCOPES.join(' '),
      code_challenge: 'chal',
      code_challenge_method: 'S256',
      state: 'st',
      access_type: 'offline'
    })
  })
})

describe('signIn', () => {
  /** Plays the browser: opens Google's page, and Google sends it back with `params`. */
  const browser =
    (params: (sent: URL) => Record<string, string>) =>
    (url: string): void => {
      const sent = new URL(url)
      const back = new URL(sent.searchParams.get('redirect_uri')!)
      for (const [key, value] of Object.entries(params(sent))) back.searchParams.set(key, value)
      void fetch(back)
    }

  it('swaps the code for a refresh token, sending the PKCE verifier', async () => {
    const calls = fakeGoogle(() => ({ refresh_token: 'refresh', scope: SCOPES.join(' ') }))
    let challenge = ''
    const pending = signIn(
      client,
      browser((sent) => {
        challenge = sent.searchParams.get('code_challenge')!
        return { code: 'the-code', state: sent.searchParams.get('state')! }
      })
    )

    await expect(pending.done).resolves.toEqual({ refreshToken: 'refresh' })
    const body = calls[0].body!
    expect(body.get('code')).toBe('the-code')
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(
      challenge
    )
  })

  it('ignores a reply with the wrong state', async () => {
    fakeGoogle(() => ({ refresh_token: 'refresh', scope: SCOPES.join(' ') }))
    const pending = signIn(
      client,
      browser(() => ({ code: 'stolen', state: 'wrong' }))
    )
    // Still waiting, so cancelling is what ends it.
    await new Promise((resolve) => setTimeout(resolve, 50))
    pending.cancel()
    await expect(pending.done).rejects.toBeInstanceOf(SignInCancelledError)
  })

  it('treats "Cancel" on Google’s page as cancelled', async () => {
    fakeGoogle(() => ({}))
    const pending = signIn(
      client,
      browser((sent) => ({ error: 'access_denied', state: sent.searchParams.get('state')! }))
    )
    await expect(pending.done).rejects.toBeInstanceOf(SignInCancelledError)
  })

  it('says so when a permission box was unticked', async () => {
    fakeGoogle(() => ({ refresh_token: 'refresh', scope: SCOPES[0] }))
    const pending = signIn(
      client,
      browser((sent) => ({ code: 'c', state: sent.searchParams.get('state')! }))
    )
    await expect(pending.done).rejects.toThrow('tick every box')
  })
})

describe('accessToken', () => {
  it('reports an expired sign-in as signed out', async () => {
    fakeGoogle(() => ({ error: 'invalid_grant' }), 400)
    await expect(accessToken(client, 'old')).rejects.toBeInstanceOf(SignedOutError)
  })
})

describe('toSyncedEvent', () => {
  it('turns a timed event into milliseconds', () => {
    expect(
      toSyncedEvent('cal', {
        id: 'e1',
        etag: '"1"',
        summary: 'Standup',
        start: { dateTime: '2026-11-24T09:00:00-05:00' },
        end: { dateTime: '2026-11-24T09:15:00-05:00' }
      })
    ).toEqual({
      calendarId: 'cal',
      externalId: 'e1',
      etag: '"1"',
      title: 'Standup',
      location: undefined,
      notes: undefined,
      startMs: Date.parse('2026-11-24T14:00:00Z'),
      endMs: Date.parse('2026-11-24T14:15:00Z')
    })
  })

  it('keeps all-day events as dates, and names untitled ones', () => {
    expect(
      toSyncedEvent('cal', { id: 'e2', start: { date: '2026-11-26' }, end: { date: '2026-11-27' } })
    ).toMatchObject({ title: '(No title)', startDay: '2026-11-26', endDay: '2026-11-27' })
  })

  it('skips cancelled events and ones you declined', () => {
    const when = { start: { date: '2026-11-26' }, end: { date: '2026-11-27' } }
    expect(toSyncedEvent('cal', { id: 'a', status: 'cancelled', ...when })).toBeUndefined()
    expect(
      toSyncedEvent('cal', {
        id: 'b',
        attendees: [{ self: true, responseStatus: 'declined' }],
        ...when
      })
    ).toBeUndefined()
  })
})

describe('listEvents', () => {
  it('follows every page and expands repeating events', async () => {
    const event = (id: string): object => ({
      id,
      start: { date: '2026-11-26' },
      end: { date: '2026-11-27' }
    })
    const calls = fakeGoogle((url) =>
      new URL(url).searchParams.get('pageToken')
        ? { items: [event('b')] }
        : { items: [event('a')], nextPageToken: 'p2' }
    )

    const events = await listEvents('token', 'me@x', new Date(0), new Date(1))

    expect(events.map((e) => e.externalId)).toEqual(['a', 'b'])
    expect(calls).toHaveLength(2)
    const first = new URL(calls[0].url)
    expect(first.pathname).toBe('/calendar/v3/calendars/me%40x/events')
    expect(first.searchParams.get('singleEvents')).toBe('true')
  })

  it('leaves out events whose iCalUID it is told to skip', async () => {
    const when = { start: { date: '2026-11-26' }, end: { date: '2026-11-27' } }
    fakeGoogle(() => ({
      items: [
        { id: 'a', iCalUID: 'event-assignment-1', ...when },
        { id: 'b', iCalUID: 'mine@google.com', ...when }
      ]
    }))
    const events = await listEvents(
      'token',
      'cal',
      new Date(0),
      new Date(1),
      new Set(['event-assignment-1'])
    )
    expect(events.map((e) => e.externalId)).toEqual(['b'])
  })
})

describe('toEventBody', () => {
  const zone = 'America/New_York'
  // Built from local times, so the tests pass in any time zone.
  const at = (y: number, m: number, d: number, h: number, min = 0): string =>
    new Date(y, m - 1, d, h, min).toISOString()

  it('turns a task into an event that carries its id', () => {
    expect(
      toEventBody(
        { id: 't1', title: 'Essay', notes: 'Draft', day: '2026-12-03', start: 540, end: 600 },
        zone
      )
    ).toEqual({
      summary: 'Essay',
      description: 'Draft',
      start: { dateTime: at(2026, 12, 3, 9), timeZone: zone },
      end: { dateTime: at(2026, 12, 3, 10), timeZone: zone },
      extendedProperties: { private: { taskId: 't1' } }
    })
  })

  it('ends past midnight on the next day, and lasts 30 minutes without an end', () => {
    const late = toEventBody(
      { id: 't', title: 'x', day: '2026-12-31', start: 1380, end: 1500 },
      zone
    )
    expect(late.end.dateTime).toBe(at(2027, 1, 1, 1))
    const short = toEventBody({ id: 't', title: 'x', day: '2026-12-03', start: 540 }, zone)
    expect(short.end.dateTime).toBe(at(2026, 12, 3, 9, 30))
    expect(short.description).toBe('')
  })
})

describe('toEventPlace', () => {
  const at = (y: number, m: number, d: number, h: number, min = 0): string =>
    new Date(y, m - 1, d, h, min).toISOString()

  it('reads a moved event back as a local day and minutes, past midnight too', () => {
    expect(
      toEventPlace({
        id: 'e',
        summary: 'Essay',
        start: { dateTime: at(2026, 12, 4, 23) },
        end: { dateTime: at(2026, 12, 5, 1) }
      })
    ).toEqual({ title: 'Essay', day: '2026-12-04', start: 1380, end: 1500 })
  })

  it('keeps only the day of an all-day event, and nothing of a deleted one', () => {
    expect(
      toEventPlace({ id: 'e', start: { date: '2026-12-04' }, end: { date: '2026-12-05' } })
    ).toEqual({ title: '(No title)', day: '2026-12-04' })
    expect(toEventPlace({ id: 'e', status: 'cancelled' })).toBeUndefined()
  })
})

describe('changing the app’s calendar', () => {
  it('makes the calendar with a name and time zone', async () => {
    const calls = fakeGoogle(() => ({ id: 'cal-1' }))
    await expect(createCalendar('token', 'Productivity App', 'Europe/London')).resolves.toBe(
      'cal-1'
    )
    expect(calls[0]).toMatchObject({
      url: 'https://www.googleapis.com/calendar/v3/calendars',
      method: 'POST',
      json: { summary: 'Productivity App', timeZone: 'Europe/London' }
    })
  })

  it('adds an event and returns its id and etag', async () => {
    const calls = fakeGoogle(() => ({ id: 'e1', etag: '"1"' }))
    const body = toEventBody({ id: 't', title: 'x', day: '2026-12-03', start: 540 }, 'UTC')
    await expect(insertEvent('token', 'a@b', body)).resolves.toMatchObject({
      id: 'e1',
      etag: '"1"'
    })
    expect(calls[0]).toMatchObject({ method: 'POST', json: body })
    expect(new URL(calls[0].url).pathname).toBe('/calendar/v3/calendars/a%40b/events')
  })

  it('counts deleting an event that is already gone as done', async () => {
    const calls = fakeGoogle(() => ({}), 410)
    await expect(deleteEvent('token', 'cal', 'e1')).resolves.toBeUndefined()
    expect(calls[0].method).toBe('DELETE')
  })

  it('reports a refused sign-in, and a deleted calendar', async () => {
    fakeGoogle(() => ({}), 401)
    await expect(createCalendar('token', 'x', 'UTC')).rejects.toBeInstanceOf(SignedOutError)
    fakeGoogle(() => ({}), 404)
    await expect(listAppEvents('token', 'gone')).rejects.toBeInstanceOf(NotFoundError)
  })

  it('lists deleted events too', async () => {
    const calls = fakeGoogle(() => ({ items: [{ id: 'e1', status: 'cancelled' }] }))
    await expect(listAppEvents('token', 'cal')).resolves.toHaveLength(1)
    expect(new URL(calls[0].url).searchParams.get('showDeleted')).toBe('true')
  })
})
