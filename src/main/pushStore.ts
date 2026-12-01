import type Database from 'better-sqlite3'
import type { EventPlace, TimedTask } from './google'

// The app's side of copying tasks to Google Calendar: which tasks should be
// there, and which event each one already has. connections.ts does the talking
// to Google.

/** A task's event in Google, as the app last left it. */
export interface TaskLink {
  taskId: string
  eventId: string
  /** Google's version tag for the event. A different one means it was edited in Google. */
  etag?: string
  /** The task as it was sent (see `fingerprint`). A different one means it was edited here. */
  fingerprint: string
}

export interface PushStore {
  /** Open tasks with a day from `from` to `to` (both included) and a start time. */
  timedTasks(from: string, to: string): TimedTask[]
  /** The events this connection holds fro tasks. */
  links(connectionId: string): TaskLink[]
  /** Records a task's event, or its new etag and fingerprint after a change. */
  saveLink(connectionId: string, link: TaskLink): void
  removeLink(taskId: string): void
  /** Forgets every event of this connection, such as when copying is turned off. */
  removeLinks(connectionId: string): void
  /**
   * Moves a task to where its event was put in Google. Undefined means the event
   * was deleted there: the task keeps its day and loses its time.
   */
  placeTask(taskId: string, place: EventPlace | undefined): void
}

/** Everything about a task that its event shows, as one string, to spot changes. */
export const fingerprint = (task: TimedTask): string =>
  JSON.stringify([task.title, task.notes ?? '', task.day, task.start, task.end ?? null])

interface TimedRow {
  id: string
  title: string
  notes: string | null
  day: string
  start_min: number
  end_min: number | null
}
interface LinkRow {
  task_id: string
  event_id: string
  etag: string | null
  fingerprint: string
}

/** Queries for copying tasks to Google. Expects migration v5, so open the task store on `db` first. */
export function openPushStore(db: Database.Database): PushStore {
  return {
    timedTasks(from: string, to: string): TimedTask[] {
      const rows = db
        .prepare(
          `SELECT id, title, notes, day, start_min, end_min FROM task
                        WHERE done_at IS NULL AND start_min IS NOT NULL AND day BETWEEN ? AND ?`
        )
        .all(from, to) as TimedRow[]
      return rows.map((r) => ({
        id: r.id,
        title: r.title,
        notes: r.notes ?? undefined,
        day: r.day,
        start: r.start_min,
        end: r.end_min ?? undefined
      }))
    },

    links(connectionId: string): TaskLink[] {
      const rows = db
        .prepare(
          'SELECT task_id, event_id, etag, fingerprint FROM task_event WHERE connection_id = ?'
        )
        .all(connectionId) as LinkRow[]
      return rows.map((r) => ({
        taskId: r.task_id,
        eventId: r.event_id,
        etag: r.etag ?? undefined,
        fingerprint: r.fingerprint
      }))
    },

    saveLink(connectionId: string, link: TaskLink): void {
      db.prepare(
        `INSERT INTO task_event (task_id, connection_id, event_id, etag, fingerprint)
                    VALUES (@taskId, @connectionId, @eventId, @etag, @fingerprint)
                    ON CONFLICT (task_id) DO UPDATE SET
                        connection_id = excluded.connection_id, event_id = excluded.event_id,
                        etag = excluded.etag, fingerprint = excluded.fingerprint`
      ).run({ ...link, connectionId, etag: link.etag ?? null })
    },

    removeLink(taskId: string): void {
      db.prepare('DELETE FROM task_event WHERE task_id = ?').run(taskId)
    },

    removeLinks(connectionId: string): void {
      db.prepare('DELETE FROM task_event WHERE connection_id = ?').run(connectionId)
    },

    placeTask(taskId: string, place: EventPlace | undefined): void {
      if (!place) {
        db.prepare('UPDATE task SET start_min = NULL, end_min = NULL WHERE id = ?').run(taskId)
        return
      }
      db.prepare(
        `UPDATE task SET title = @title, day = @day, start_min = @start, end_min = @end WHERE id = @id`
      ).run({
        id: taskId,
        title: place.title,
        day: place.day,
        start: place.start ?? null,
        end: place.end ?? null
      })
    }
  }
}
