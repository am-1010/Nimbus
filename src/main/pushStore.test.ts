import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { openEventStore, type EventStore } from './eventStore'
import { fingerprint, openPushStore, type PushStore } from './pushStore'
import { openTaskStore, type TaskStore } from './taskStore'

let tasks: TaskStore
let events: EventStore
let push: PushStore
beforeEach(() => {
  const db = new Database(':memory:')
  tasks = openTaskStore(db)
  events = openEventStore(db)
  push = openPushStore(db)
})

const idOf = (title: string): string =>
  tasks.getTasksForRange('2026-01-01', '2026-12-31').find((t) => t.title === title)!.id

describe('timedTasks', () => {
  it('lists open tasks with a start time in the range', () => {
    tasks.addTask({ title: 'Essay', day: '2026-12-03', start: 540, end: 600, notes: 'Draft' })
    tasks.addTask({ title: 'No end', day: '2026-12-04', start: 600 })
    tasks.addTask({ title: 'No time', day: '2026-12-03' })
    tasks.addTask({ title: 'Too late', day: '2027-01-10', start: 540 })
    tasks.addTask({ title: 'Done', day: '2026-12-03', start: 700 })
    tasks.toggleTask(idOf('Done'))

    expect(push.timedTasks('2026-12-01', '2026-12-31')).toEqual([
      {
        id: idOf('Essay'),
        title: 'Essay',
        notes: 'Draft',
        day: '2026-12-03',
        start: 540,
        end: 600
      },
      {
        id: idOf('No end'),
        title: 'No end',
        notes: undefined,
        day: '2026-12-04',
        start: 600,
        end: undefined
      }
    ])
  })
})

describe('links', () => {
  it('saves, updates and removes a task’s event', () => {
    const a = events.addConnection({ provider: 'google', name: 'A' })
    const b = events.addConnection({ provider: 'google', name: 'B' })
    push.saveLink(a, { taskId: 't1', eventId: 'e1', etag: '"1"', fingerprint: 'f1' })
    push.saveLink(a, { taskId: 't1', eventId: 'e1', etag: '"2"', fingerprint: 'f2' })
    push.saveLink(a, { taskId: 't2', eventId: 'e2', fingerprint: 'f' })
    push.saveLink(b, { taskId: 't3', eventId: 'e3', fingerprint: 'f' })

    expect(push.links(a)).toEqual([
      { taskId: 't1', eventId: 'e1', etag: '"2"', fingerprint: 'f2' },
      { taskId: 't2', eventId: 'e2', etag: undefined, fingerprint: 'f' }
    ])

    push.removeLink('t2')
    expect(push.links(a).map((l) => l.taskId)).toEqual(['t1'])
    push.removeLinks(a)
    expect(push.links(a)).toEqual([])
    expect(push.links(b)).toHaveLength(1)

    events.removeConnection(b)
    expect(push.links(b)).toEqual([])
  })
})

describe('placeTask', () => {
  it('moves a task to where its event was put in Google', () => {
    tasks.addTask({ title: 'Essay', day: '2026-12-03', start: 540, end: 600 })
    push.placeTask(idOf('Essay'), { title: 'Essay!', day: '2026-12-05', start: 1380, end: 1500 })

    expect(tasks.getTasksForDay('2026-12-05')).toEqual([
      expect.objectContaining({ title: 'Essay!', day: '2026-12-05', start: 1380, end: 1500 })
    ])
  })

  it('keeps the day and drops the time when the event was deleted in Google', () => {
    tasks.addTask({ title: 'Essay', day: '2026-12-03', start: 540, end: 600 })
    push.placeTask(idOf('Essay'), undefined)

    const [task] = tasks.getTasksForDay('2026-12-03')
    expect(task).toMatchObject({ title: 'Essay', day: '2026-12-03' })
    expect(task.start).toBeUndefined()
    expect(task.end).toBeUndefined()
  })
})

describe('fingerprint', () => {
  it('changes when anything the event shows changes', () => {
    const task = { id: 't', title: 'Essay', day: '2026-12-03', start: 540, end: 600 }
    expect(fingerprint(task)).toBe(fingerprint({ ...task }))
    expect(fingerprint(task)).not.toBe(fingerprint({ ...task, start: 555 }))
    expect(fingerprint(task)).not.toBe(fingerprint({ ...task, notes: 'x' }))
    expect(fingerprint(task)).not.toBe(fingerprint({ ...task, end: undefined }))
  })
})
