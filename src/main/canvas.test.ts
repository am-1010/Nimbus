import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedUrl, fetchFeed, fromFeed, splitCourse } from './canvas'

const local = (y: number, m: number, d: number, h: number, min: number): number =>
  new Date(y, m - 1, d, h, min).getTime()

describe('feedUrl', () => {
  it('accepts a Canvas feed link, also as webcal://', () => {
    const link = 'school.instructure.com/feeds/calendars/user_abc.ics'
    expect(feedUrl(` https://${link} `).href).toBe(`https://${link}`)
    expect(feedUrl(`webcal://${link}`).href).toBe(`https://${link}`)
  })

  it('turns down anything else, saying where to find the right link', () => {
    expect(() => feedUrl('hello')).toThrow('Calendar Feed')
    expect(() => feedUrl('https://school.instructure.com/courses/1')).toThrow('Calendar Feed')
    expect(() => feedUrl('http://school.instructure.com/feeds/calendars/user_abc.ics')).toThrow()
  })
})

describe('splitCourse', () => {
  it('takes the course off the end of the title', () => {
    expect(splitCourse('Essay 2 [ENGL 101 Fall 2026]')).toEqual({
      title: 'Essay 2',
      course: 'ENGL 101 Fall 2026'
    })
    expect(splitCourse('Club fair')).toEqual({ title: 'Club fair' })
  })
})

describe('fromFeed', () => {
  it('makes assignments into tasks due on their local day and time', () => {
    const { tasks, events } = fromFeed([
      {
        uid: 'event-assignment-1',
        summary: 'Lab 5 [CHEM 110]',
        url: 'https://school.instructure.com/courses/2/assignments/1',
        start: { ms: local(2026, 12, 3, 23, 59) },
        end: { ms: local(2026, 12, 3, 23, 59) }
      },
      {
        uid: 'event-assignment-override-7',
        summary: 'Quiz 3 [CHEM 110]',
        start: { day: '2026-12-05' }
      }
    ])
    expect(tasks).toEqual([
      {
        externalId: 'event-assignment-1',
        title: 'Lab 5',
        course: 'CHEM 110',
        url: 'https://school.instructure.com/courses/2/assignments/1',
        dueDay: '2026-12-03',
        dueMin: 1439
      },
      {
        externalId: 'event-assignment-override-7',
        title: 'Quiz 3',
        course: 'CHEM 110',
        url: undefined,
        dueDay: '2026-12-05'
      }
    ])
    expect(events).toEqual([])
  })

  it('makes everything else into events, with the course in the title', () => {
    const { tasks, events } = fromFeed([
      {
        uid: 'event-calendar-event-9',
        summary: 'Office hours [CHEM 110]',
        location: 'Room 204',
        start: { ms: local(2026, 12, 2, 14, 0) },
        end: { ms: local(2026, 12, 2, 15, 0) }
      },
      { uid: 'event-calendar-event-10', summary: 'Reading day', start: { day: '2026-12-07' } }
    ])
    expect(tasks).toEqual([])
    expect(events).toEqual([
      {
        calendarId: 'canvas',
        externalId: 'event-calendar-event-9',
        title: 'Office hours · CHEM 110',
        location: 'Room 204',
        startMs: local(2026, 12, 2, 14, 0),
        endMs: local(2026, 12, 2, 15, 0)
      },
      {
        calendarId: 'canvas',
        externalId: 'event-calendar-event-10',
        title: 'Reading day',
        location: undefined,
        startDay: '2026-12-07',
        endDay: '2026-12-08'
      }
    ])
  })
})

describe('fetchFeed', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  const url = new URL('https://school.instructure.com/feeds/calendars/user_abc.ics')
  const answer = (body: string, status = 200): void => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(body, { status })))
  }

  it('reads the calendar Canvas sends', async () => {
    answer(
      'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:event-assignment-1\r\nDTSTART;VALUE=DATE:20261205\r\nSUMMARY:Quiz\r\nEND:VEVENT\r\nEND:VCALENDAR'
    )
    await expect(fetchFeed(url)).resolves.toEqual([
      expect.objectContaining({ uid: 'event-assignment-1', summary: 'Quiz' })
    ])
  })

  it('says to copy the link again when Canvas turns it down', async () => {
    answer('Not found', 404)
    await expect(fetchFeed(url)).rejects.toThrow('copy it again')
  })

  it('turns down a page that isn’t a calendar, such as a login page', async () => {
    answer('<html>Log in</html>')
    await expect(fetchFeed(url)).rejects.toThrow('isn’t a calendar')
  })
})
