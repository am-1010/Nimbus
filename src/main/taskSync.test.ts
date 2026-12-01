import { describe, expect, it } from 'vitest'
import type { GoogleEvent, TimedTask } from './google'
import { fingerprint, type TaskLink } from './pushStore'
import { planPull, planPush } from './taskSync'

const task = (id: string, start = 540): TimedTask => ({
  id,
  title: `Task ${id}`,
  day: '2026-12-03',
  start,
  end: start + 60
})
const linkOf = (t: TimedTask, etag = '"1"'): TaskLink => ({
  taskId: t.id,
  eventId: `e-${t.id}`,
  etag,
  fingerprint: fingerprint(t)
})
/** Local time as Google writes it, so the tests pass in any time zone. */
const at = (day: string, minutes: number): string => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d, 0, minutes).toISOString()
}
const eventOf = (t: TimedTask, etag = '"1"', changes: Partial<GoogleEvent> = {}): GoogleEvent => ({
  id: `e-${t.id}`,
  etag,
  summary: t.title,
  start: { dateTime: at(t.day, t.start) },
  end: { dateTime: at(t.day, t.end!) },
  ...changes
})

describe('planPush', () => {
  it('adds new tasks, changes edited ones, and removes ones that should no longer be there', () => {
    const kept = task('kept')
    const edited = task('edited')
    const gone = task('gone')
    const added = task('added')
    const links = [linkOf(kept), linkOf(edited), linkOf(gone)]

    const push = planPush([kept, { ...edited, start: 600 }, added], links)

    expect(push.insert).toEqual([added])
    expect(push.patch).toEqual([{ task: { ...edited, start: 600 }, link: linkOf(edited) }])
    expect(push.remove).toEqual([linkOf(gone)])
  })
})

describe('planPull', () => {
  it('leaves events nobody changed alone', () => {
    const t = task('a')
    expect(planPull([linkOf(t)], [eventOf(t)], new Map([[t.id, t]]))).toEqual({
      moves: [],
      forget: []
    })
  })

  it('moves a task whose event was moved in Google, and records it as sent', () => {
    const t = task('a')
    const moved = eventOf(t, '"2"', {
      summary: 'Renamed',
      start: { dateTime: at('2026-12-04', 600) },
      end: { dateTime: at('2026-12-04', 630) }
    })

    const { moves, forget } = planPull([linkOf(t)], [moved], new Map([[t.id, t]]))

    const place = { title: 'Renamed', day: '2026-12-04', start: 600, end: 630 }
    expect(moves).toEqual([
      {
        taskId: 'a',
        place,
        link: {
          ...linkOf(t),
          etag: '"2"',
          fingerprint: fingerprint({ ...t, ...place })
        }
      }
    ])
    expect(forget).toEqual([])
    // So the push that follows has nothing to send back.
    const after = { ...t, ...place }
    expect(planPush([after], [moves[0].link]).patch).toEqual([])
  })

  it('drops the time of a task whose event was deleted in Google', () => {
    const t = task('a')
    const { moves, forget } = planPull(
      [linkOf(t)],
      [eventOf(t, '"2"', { status: 'cancelled' })],
      new Map([[t.id, t]])
    )
    expect(moves.map((m) => [m.taskId, m.place])).toEqual([['a', undefined]])
    expect(forget).toEqual(['a'])
  })

  it('lets the app win when the task changed in both places', () => {
    const t = task('a')
    const editedHere = { ...t, title: 'Edited here' }
    const tasks = new Map([[t.id, editedHere]])

    expect(planPull([linkOf(t)], [eventOf(t, '"2"', { summary: 'Edited there' })], tasks)).toEqual({
      moves: [],
      forget: []
    })
    // Deleted in Google but changed here: forgotten, so it is sent again as a new event.
    expect(
      planPull([linkOf(t)], [eventOf(t, '"2"', { status: 'cancelled' })], tasks).forget
    ).toEqual(['a'])
  })

  it('forgets links whose event is gone from Google altogether', () => {
    const t = task('a')
    expect(planPull([linkOf(t)], [], new Map([[t.id, t]])).forget).toEqual(['a'])
  })
})
