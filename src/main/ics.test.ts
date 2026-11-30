import { describe, expect, it } from 'vitest'
import { parseIcs } from './ics'

const calendar = (...lines: string[]): string =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n')

describe('parseIcs', () => {
  it('reads UTC times, all-day dates, folded lines and escaped text', () => {
    const events = parseIcs(
      calendar(
        'BEGIN:VEVENT',
        'UID:event-assignment-1',
        'DTSTART:20261202T045900Z',
        'DTEND:20261202T045900Z',
        'SUMMARY:Essay 2\\, final draft [ENGL 101]',
        'URL;VALUE=URI:https://school.instructure.com/courses/1/assignme',
        ' nts/1',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:event-calendar-event-9',
        'DTSTART;VALUE=DATE:20261207',
        'DTEND;VALUE=DATE:20261209',
        'SUMMARY:Reading days',
        'DESCRIPTION:No classes.\\nLibrary open late.',
        'END:VEVENT'
      )
    )
    expect(events).toEqual([
      {
        uid: 'event-assignment-1',
        summary: 'Essay 2, final draft [ENGL 101]',
        description: undefined,
        location: undefined,
        url: 'https://school.instructure.com/courses/1/assignments/1',
        start: { ms: Date.UTC(2026, 11, 2, 4, 59) },
        end: { ms: Date.UTC(2026, 11, 2, 4, 59) }
      },
      {
        uid: 'event-calendar-event-9',
        summary: 'Reading days',
        description: 'No classes.\nLibrary open late.',
        location: undefined,
        url: undefined,
        start: { day: '2026-12-07' },
        end: { day: '2026-12-09' }
      }
    ])
  })

  it('converts times given in a named time zone, across daylight saving', () => {
    const [winter, summer] = parseIcs(
      calendar(
        'BEGIN:VEVENT',
        'UID:a',
        'DTSTART;TZID=America/New_York:20261201T235900',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:b',
        'DTSTART;TZID="America/New_York":20260308T030000',
        'END:VEVENT'
      )
    )
    expect(winter.start).toEqual({ ms: Date.UTC(2026, 11, 2, 4, 59) })
    // 3 am on the morning the clocks go forward is already summer time (UTC-4).
    expect(summer.start).toEqual({ ms: Date.UTC(2026, 2, 8, 7, 0) })
  })

  it('ignores a reminder’s text inside an event, and events with no start', () => {
    const events = parseIcs(
      calendar(
        'BEGIN:VEVENT',
        'UID:a',
        'BEGIN:VALARM',
        'DESCRIPTION:Reminder',
        'END:VALARM',
        'DTSTART:20261201T120000Z',
        'SUMMARY:Office hours',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:no-start',
        'SUMMARY:Broken',
        'END:VEVENT'
      )
    )
    expect(events.map((e) => [e.uid, e.summary, e.description])).toEqual([
      ['a', 'Office hours', undefined]
    ])
  })
})
