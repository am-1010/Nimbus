import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { openEventStore, type EventStore, type SyncedEvent, type SyncedTask } from './eventStore'
import { openTaskStore, type TaskStore } from './taskStore'

// A fresh in-memory database for every test. The task store makes the tables.
let store: EventStore
let tasks: TaskStore
beforeEach(() => {
  const db = new Database(':memory:')
  tasks = openTaskStore(db)
  store = openEventStore(db)
})

/** Milliseconds for a local date and time, so the tests pass in any time zone. */
const at = (day: string, hour: number, minute = 0): number => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d, hour, minute).getTime()
}

const timed = (externalId: string, title: string, start: number, end: number): SyncedEvent => ({
  calendarId: 'cal',
  externalId,
  title,
  startMs: start,
  endMs: end
})

describe('connections', () => {
  it('lists connections with their event count, but never their secret', () => {
    const id = store.addConnection({ provider: 'google', name: 'Work', secret: Buffer.from('s') })
    store.syncEvents(id, 'cal', [timed('a', 'Standup', at('2026-11-23', 9), at('2026-11-23', 10))])

    const [connection] = store.listConnections()
    expect(connection).toEqual({
      id,
      provider: 'google',
      name: 'Work',
      lastSyncedAt: expect.any(Number),
      lastError: undefined,
      eventCount: 1,
      taskCount: 0,
      tasksInGoogle: false
    })
    expect(store.getSecret(id)?.toString()).toBe('s')
  })

  it('removing a connection removes its events', () => {
    const id = store.addConnection({ provider: 'sample', name: 'Sample' })
    store.syncEvents(id, 'cal', [timed('a', 'Gone', at('2026-11-23', 9), at('2026-11-23', 10))])

    store.removeConnection(id)
    expect(store.listConnections()).toEqual([])
    expect(store.getEventsForRange('2026-11-23', '2026-11-23')).toEqual([])
  })

  it('lists the ids of everything a kind of connection brought in', () => {
    const canvas = store.addConnection({ provider: 'canvas', name: 'Canvas' })
    const google = store.addConnection({ provider: 'google', name: 'Work' })
    store.syncEvents(canvas, 'canvas', [
      timed('event-calendar-event-1', 'Office hours', at('2026-12-01', 9), at('2026-12-01', 10))
    ])
    store.syncEvents(google, 'cal', [
      timed('g1', 'Standup', at('2026-12-01', 9), at('2026-12-01', 10))
    ])
    const assignment = { title: 'Essay', dueDay: '2026-12-04' }
    store.syncTasks(
      canvas,
      [
        { ...assignment, externalId: 'event-assignment-1' },
        { ...assignment, externalId: 'event-assignment-2' }
      ],
      '2026-11-30'
    )
    tasks.deleteTask(tasks.getTasksForRange('2026-12-01', '2026-12-31')[0].id)

    expect([...store.externalIdsOf('canvas')].sort()).toEqual([
      'event-assignment-1',
      'event-assignment-2',
      'event-calendar-event-1'
    ])
  })

  it('keeps settings, changing only the ones given', () => {
    const id = store.addConnection({ provider: 'google', name: 'Work' })
    expect(store.getSettings(id)).toEqual({})

    store.updateSettings(id, { tasksInGoogle: true })
    store.updateSettings(id, { appCalendarId: 'cal-1' })

    expect(store.getSettings(id)).toEqual({ tasksInGoogle: true, appCalendarId: 'cal-1' })
    expect(store.listConnections()[0].tasksInGoogle).toBe(true)
  })

  it('records a failed sync until the next one works', () => {
    const id = store.addConnection({ provider: 'apple', name: 'iCloud' })
    store.setSyncError(id, 'Wrong password')
    expect(store.listConnections()[0].lastError).toBe('Wrong password')

    store.syncEvents(id, 'cal', [])
    expect(store.listConnections()[0].lastError).toBeUndefined()
  })
})

describe('setSecret', () => {
  it('replaces the saved secret, such as after signing in again', () => {
    const id = store.addConnection({ provider: 'google', name: 'Work', secret: Buffer.from('old') })
    store.setSecret(id, Buffer.from('new'))
    expect(store.getSecret(id)?.toString()).toBe('new')
  })
})

describe('syncEvents', () => {
  it('updates events it already has, keeps their id, and drops ones no longer sent', () => {
    const id = store.addConnection({ provider: 'google', name: 'Work' })
    store.syncEvents(id, 'cal', [
      timed('a', 'Old title', at('2026-11-23', 9), at('2026-11-23', 10)),
      timed('b', 'Cancelled', at('2026-11-23', 11), at('2026-11-23', 12))
    ])
    const [before] = store.getEventsForRange('2026-11-23', '2026-11-23')

    store.syncEvents(id, 'cal', [
      timed('a', 'New title', at('2026-11-23', 9), at('2026-11-23', 10))
    ])

    const after = store.getEventsForRange('2026-11-23', '2026-11-23')
    expect(after.map((e) => [e.id, e.title])).toEqual([[before.id, 'New title']])
  })

  it('leaves the connection’s other calendars alone', () => {
    const id = store.addConnection({ provider: 'google', name: 'Work' })
    store.syncEvents(id, 'cal', [timed('a', 'Mine', at('2026-11-23', 9), at('2026-11-23', 10))])
    store.syncEvents(id, 'other', [])

    expect(store.getEventsForRange('2026-11-23', '2026-11-23').map((e) => e.title)).toEqual([
      'Mine'
    ])
  })

  it('drops the events of calendars that are no longer synced', () => {
    const id = store.addConnection({ provider: 'google', name: 'Work' })
    store.syncEvents(id, 'cal', [timed('a', 'Kept', at('2026-11-23', 9), at('2026-11-23', 10))])
    store.syncEvents(id, 'old', [
      { ...timed('b', 'Gone', at('2026-11-23', 11), at('2026-11-23', 12)), calendarId: 'old' }
    ])

    store.keepCalendars(id, ['cal'])

    expect(store.getEventsForRange('2026-11-23', '2026-11-23').map((e) => e.title)).toEqual([
      'Kept'
    ])
  })
})

describe('getEventsForRange', () => {
  let id: string
  beforeEach(() => {
    id = store.addConnection({ provider: 'sample', name: 'Sample' })
  })

  it('gives timed events their local day and minutes, with late ones running past 1440', () => {
    store.syncEvents(id, 'cal', [
      timed('a', 'Lecture', at('2026-11-23', 10), at('2026-11-23', 11, 20)),
      timed('b', 'Night shift', at('2026-11-23', 23), at('2026-11-24', 1, 30)),
      timed('c', 'Next week', at('2026-11-30', 9), at('2026-11-30', 10))
    ])

    expect(
      store
        .getEventsForRange('2026-11-23', '2026-11-24')
        .map((e) => [e.title, e.day, e.start, e.end])
    ).toEqual([
      ['Lecture', '2026-11-23', 600, 680],
      ['Night shift', '2026-11-23', 1380, 1530]
    ])
  })

  it('finds an event from the day before that runs into the range', () => {
    store.syncEvents(id, 'cal', [timed('b', 'Night', at('2026-11-22', 23), at('2026-11-23', 1))])
    expect(store.getEventsForRange('2026-11-23', '2026-11-23').map((e) => e.day)).toEqual([
      '2026-11-22'
    ])
  })

  it('repeats an all-day event on each day it covers, within the range', () => {
    store.syncEvents(id, 'cal', [
      // Fri to Mon; the end day is the day after the last one.
      {
        calendarId: 'cal',
        externalId: 'trip',
        title: 'Trip',
        startDay: '2026-11-20',
        endDay: '2026-11-24'
      }
    ])

    expect(
      store.getEventsForRange('2026-11-22', '2026-11-29').map((e) => [e.title, e.day, e.start])
    ).toEqual([
      ['Trip', '2026-11-22', undefined],
      ['Trip', '2026-11-23', undefined]
    ])
  })
})

describe('syncTasks', () => {
  const essay: SyncedTask = {
    externalId: 'event-assignment-1',
    title: 'Essay 2',
    course: 'ENGL 101',
    dueDay: '2026-12-04',
    dueMin: 1439,
    url: 'https://school.instructure.com/courses/1/assignments/1'
  }
  let id: string
  beforeEach(() => {
    id = store.addConnection({ provider: 'canvas', name: 'Canvas' })
  })
  const all = (): ReturnType<TaskStore['getTasksForRange']> =>
    tasks.getTasksForRange('2026-01-01', '2026-12-31')

  it('adds each one on its due day, with its course and link', () => {
    store.syncTasks(id, [essay], '2026-11-30')

    expect(all()).toEqual([
      expect.objectContaining({
        title: 'Essay 2',
        project: 'ENGL 101',
        source: 'canvas',
        day: '2026-12-04',
        dueDay: '2026-12-04',
        dueMin: 1439,
        url: essay.url,
        done: false
      })
    ])
    expect(store.listConnections()[0].taskCount).toBe(1)
  })

  it('follows a new due date, unless the task was moved to another day', () => {
    const lab = { ...essay, externalId: 'event-assignment-2', title: 'Lab 5' }
    store.syncTasks(id, [essay, lab], '2026-11-30')
    const moved = all().find((t) => t.title === 'Lab 5')!
    tasks.updateTask(moved.id, { title: 'Lab 5', day: '2026-12-01' })

    store.syncTasks(
      id,
      [
        { ...essay, title: 'Essay 2 (final)', dueDay: '2026-12-07' },
        { ...lab, dueDay: '2026-12-08' }
      ],
      '2026-11-30'
    )

    expect(all().map((t) => [t.title, t.day, t.dueDay])).toEqual([
      ['Lab 5', '2026-12-01', '2026-12-08'],
      ['Essay 2 (final)', '2026-12-07', '2026-12-07']
    ])
  })

  it('keeps a tick, and keeps a deleted one deleted', () => {
    const lab = { ...essay, externalId: 'event-assignment-2', title: 'Lab 5' }
    store.syncTasks(id, [essay, lab], '2026-11-30')
    const [first, second] = all()
    tasks.toggleTask(first.id)
    tasks.deleteTask(second.id)

    store.syncTasks(id, [essay, lab], '2026-11-30')

    expect(all().map((t) => [t.title, t.done])).toEqual([[first.title, true]])
  })

  it('undoing a delete brings the assignment back, still linked to Canvas', () => {
    store.syncTasks(id, [essay], '2026-11-30')
    const [task] = all()
    const before = tasks.deleteTask(task.id)!
    tasks.restoreTask(before)

    store.syncTasks(id, [{ ...essay, title: 'Essay 2 (final)' }], '2026-11-30')

    expect(all().map((t) => [t.id, t.title])).toEqual([[task.id, 'Essay 2 (final)']])
    expect(store.listConnections()[0].taskCount).toBe(1)
  })

  it('removes open ones no longer sent that are not due yet, and keeps past or done ones', () => {
    const past = {
      ...essay,
      externalId: 'event-assignment-3',
      title: 'Old quiz',
      dueDay: '2026-11-20'
    }
    const done = { ...essay, externalId: 'event-assignment-4', title: 'Handed in' }
    store.syncTasks(id, [essay, past, done], '2026-11-30')
    tasks.toggleTask(all().find((t) => t.title === 'Handed in')!.id)

    store.syncTasks(id, [], '2026-11-30')

    expect(all().map((t) => t.title)).toEqual(['Old quiz', 'Handed in'])
  })

  it('removing the connection removes its open tasks and keeps finished ones', () => {
    const done = { ...essay, externalId: 'event-assignment-4', title: 'Handed in' }
    store.syncTasks(id, [essay, done], '2026-11-30')
    tasks.toggleTask(all().find((t) => t.title === 'Handed in')!.id)

    store.removeConnection(id)

    expect(all().map((t) => t.title)).toEqual(['Handed in'])
  })
})
