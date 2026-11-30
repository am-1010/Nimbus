import type { SyncedEvent, SyncedTask } from './eventStore'
import { parseIcs, type IcsEvent, type IcsTime } from './ics'

// Canvas's calendar feed: a private link to an .ics file of your assignments and
// course events. Assignments become tasks; everything else becomes events.

/**
 * The feed link as pasted, made into one the app can fetch. Canvas shows it as
 * https://…/feeds/calendars/user_….ics; some apps hand it over as webcal://.
 */
export function feedUrl(input: string): URL {
  const text = input.trim().replace(/^webcal:\/\//i, 'https://')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error('That isn’t a link. Copy it from Canvas → Calendar → Calendar Feed.')
  }
  if (url.protocol !== 'https:' || !url.pathname.includes('/feeds/calendars/')) {
    throw new Error(
      'That doesn’t look like a Canvas calendar feed. Copy the link from Canvas → Calendar → Calendar Feed.'
    )
  }
  return url
}

/** Downloads and reads the feed. */
export async function fetchFeed(url: URL): Promise<IcsEvent[]> {
  let res: Response
  try {
    res = await fetch(url, { headers: { Accept: 'text/calendar' } })
  } catch {
    throw new Error('Couldn’t reach Canvas. Check your internet connection.')
  }
  if (res.status === 401 || res.status === 403 || res.status === 404) {
    throw new Error(
      'Canvas didn’t accept the feed link. It may have been reset: copy it again from Canvas → Calendar → Calendar Feed.'
    )
  }
  if (!res.ok) throw new Error(`Canvas answered ${res.status}.`)
  const text = await res.text()
  if (!text.includes('BEGIN:VCALENDAR'))
    throw new Error('Canvas sent something that isn’t a calendar.')
  return parseIcs(text)
}

/** Local calendar day as 'YYYY-MM-DD'. */
const dayKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const nextDay = (day: string): string => {
  const [y, m, d] = day.split('-').map(Number)
  return dayKey(new Date(y, m - 1, d + 1))
}

/** Canvas puts the course at the end of each title: "Essay 2 [ENGL 101]". */
export function splitCourse(summary: string): { title: string; course?: string } {
  const m = summary.match(/^(.*\S)\s*\[([^\]]+)\]\s*$/)
  return m ? { title: m[1], course: m[2] } : { title: summary.trim() }
}

/** Canvas ids assignments, and per-section due dates, as event-assignment-…. */
const isAssignment = (e: IcsEvent): boolean => e.uid.startsWith('event-assignment-')

function due(time: IcsTime): { dueDay: string; dueMin?: number } {
  if ('day' in time) return { dueDay: time.day }
  const d = new Date(time.ms)
  return { dueDay: dayKey(d), dueMin: d.getHours() * 60 + d.getMinutes() }
}

/** The feed as the app stores it: assignments as tasks, the rest as events. */
export function fromFeed(feed: IcsEvent[]): { tasks: SyncedTask[]; events: SyncedEvent[] } {
  const tasks: SyncedTask[] = []
  const events: SyncedEvent[] = []
  for (const e of feed) {
    const { title, course } = splitCourse(e.summary)
    if (isAssignment(e)) {
      tasks.push({
        externalId: e.uid,
        title: title || '(Untitled assignment)',
        course,
        url: e.url,
        ...due(e.start)
      })
      continue
    }
    const base = {
      calendarId: 'canvas',
      externalId: e.uid,
      title: course ? `${title} · ${course}` : title || '(No title)',
      location: e.location
    }
    if ('ms' in e.start) {
      const end = e.end && 'ms' in e.end ? e.end.ms : e.start.ms
      events.push({ ...base, startMs: e.start.ms, endMs: end })
    } else {
      const endDay = e.end && 'day' in e.end ? e.end.day : nextDay(e.start.day)
      events.push({ ...base, startDay: e.start.day, endDay })
    }
  }
  return { tasks, events }
}
