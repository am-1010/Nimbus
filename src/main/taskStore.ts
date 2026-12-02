import type Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import type { NewTaskInput, Task, TaskSource } from '../shared/types'

export interface TaskStore {
  getTasksForDay(day: string): Task[]
  getUpcomingTasks(day: string): Task[]
  getOverdueTasks(day: string): Task[]
  getTasksForRange(from: string, to: string): Task[]
  searchTasks(query: string): Task[]
  getDoneTasks(): Task[]
  addTask(input: NewTaskInput): void
  /** These three return the task as it was before, so the change can be undone. */
  updateTask(id: string, input: NewTaskInput): Task | undefined
  toggleTask(id: string): Task | undefined
  deleteTask(id: string): Task | undefined
  /**
   * Puts a task back as `task` describes it: undoes a change, or brings back a
   * task deleted since the app started (with its Canvas link, if it had one).
   */
  restoreTask(task: Task): void
}

interface TaskRow {
  id: string
  title: string
  project: string | null
  source: string | null
  day: string | null
  start_min: number | null
  end_min: number | null
  done_at: number | null
  notes: string | null
  due_day: string | null
  due_min: number | null
  url: string | null
  connection_id: string | null
  external_id: string | null
}

function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    title: r.title,
    project: r.project ?? undefined,
    source: (r.source as TaskSource | null) ?? undefined,
    day: r.day ?? undefined,
    notes: r.notes ?? undefined,
    start: r.start_min ?? undefined,
    end: r.end_min ?? undefined,
    done: r.done_at != null,
    doneAt: r.done_at ?? undefined,
    dueDay: r.due_day ?? undefined,
    dueMin: r.due_min ?? undefined,
    url: r.url ?? undefined
  }
}

/**
 * Brings `db` up to the latest schema and returns the task queries that run
 * against it. Knows nothing about Electron, so tests can pass an in-memory
 * database.
 */
export function openTaskStore(db: Database.Database): TaskStore {
  // Tasks deleted while the app is open, exactly as they were stored, so Undo
  // can bring them back with everything (such as their Canvas link)
  const deleted = new Map<string, TaskRow>()

  const rowOf = (id: string): TaskRow | undefined =>
    db.prepare('SELECT * FROM task WHERE id = ?').get(id) as TaskRow | undefined
  function hasColumn(table: string, column: string): boolean {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    return cols.some((c) => c.name === column)
  }

  // Each entry upgrades the schema by one version. PRAGMA user_version records
  // how may have run. Only ever append to this list; never edit a past entry.
  const migrations: Array<() => void> = [
    // v1: original table
    () =>
      db.exec(`
                CREATE TABLE IF NOT EXISTS task (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                project TEXT,
                source TEXT, 
                day TEXT,
                start_min INTEGER,
                end_min INTEGER,
                done_at INTEGER
                );
                CREATE INDEX IF NOT EXISTS task_day_start ON task(day, start_min);
            `),
    // v2: notes. Databases made by the previous code may already have it.
    () => {
      if (!hasColumn('task', 'notes')) db.exec('ALTER TABLE task ADD COLUMN notes TEXT')
    },
    // v3: connected calendars (Google, Apple, Canvas) and their events. The queries
    // for these live in eventStore.ts
    () =>
      db.exec(`
        CREATE TABLE connection(
          id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          name TEXT NOT NULL,
          secret BLOB,
          settings TEXT,
          last_synced_at INTEGER,
          last_error TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE event (
          id TEXT PRIMARY KEY,
          connection_id TEXT NOT NULL,
          calendar_id TEXT NOT NULL,
          external_id TEXT NOT NULL,
          etag TEXT,
          title TEXT NOT NULL,
          location TEXT,
          notes TEXT,
          start_ms INTEGER,
          end_ms INTEGER,
          start_day TEXT,
          end_day TEXT,
          UNIQUE (connection_id, calendar_id, external_id)
        );
        CREATE INDEX event_start_ms ON event(start_ms);
        CREATE INDEX event_start_day ON event(start_day);
      `),
    // v4: tasks that come from a connection, such as Canvas assigments. They keep
    // the connection's id for them so the next sync updates them instead of adding
    // them again. `dismissed` remembers the ones deleted in the app, so they stay deleted.
    () =>
      db.exec(`
        ALTER TABLE task ADD COLUMN connection_id TEXT;
        ALTER TABLE task ADD COLUMN external_id TEXT;
        ALTER TABLE task ADD COLUMN due_day TEXT;
        ALTER TABLE task ADD COLUMN due_min INTEGER;
        ALTER TABLE task ADD COLUMN url TEXT;
        CREATE UNIQUE INDEX task_external ON task(connection_id, external_id);
        CREATE TABLE dismissed (
          connection_id TEXT NOT NULL,
          external_id TEXT NOT NULL,
          PRIMARY KEY (connection_id, external_id)
        );
      `),
    // v5: tasks copied to Google Calendar as events. Remembers which event is each
    // task's, its etag (which changes when the event is edited in Google), and a
    // fingerprint of the task as last sent (which changes when it is edited here).
    () =>
      db.exec(`
        CREATE TABLE task_event (
          task_id TEXT PRIMARY KEY,
          connection_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          etag TEXT,
          fingerprint TEXT NOT NULL
        );
      `)
  ]

  const version = db.pragma('user_version', { simple: true }) as number
  db.transaction(() => {
    for (let v = version; v < migrations.length; v++) migrations[v]()
    db.pragma(`user_version = ${migrations.length}`)
  })()

  return {
    // Tasks for one local day ('YYYY-MM-DD'), plus open tasks that have no day yet.
    getTasksForDay(day: string): Task[] {
      const rows = db
        .prepare(
          `SELECT * FROM task 
                    WHERE day = ? OR (day IS NULL AND done_at IS NULL)
                    ORDER BY start_min IS NULL, start_min`
        )
        .all(day) as TaskRow[]
      return rows.map(toTask)
    },

    getUpcomingTasks(day: string): Task[] {
      const rows = db
        .prepare(
          `SELECT * FROM task
                    WHERE day > ?
                    ORDER BY day, start_min IS NULL, start_min`
        )
        .all(day) as TaskRow[]
      return rows.map(toTask)
    },

    // Unfinished tasks from days before `day`: the most recent day first, then by time.
    getOverdueTasks(day: string): Task[] {
      const rows = db
        .prepare(
          `SELECT * FROM task
            WHERE day < ? AND done_at IS NULL
            ORDER BY day DESC, start_min IS NULL, start_min`
        )
        .all(day) as TaskRow[]
      return rows.map(toTask)
    },

    // Evert task dated from `from` to `to`, both included ('YYYY-MM-DD').
    getTasksForRange(from: string, to: string): Task[] {
      const rows = db
        .prepare(
          `SELECT * FROM TASK
             WHERE day BETWEEN ? AND ?
             ORDER BY day, start_min IS NULL, start_min`
        )
        .all(from, to) as TaskRow[]
      return rows.map(toTask)
    },

    // Every task whose title or notes contain `query`, in any case. Tasks with no
    // date come first, then the newest day first. At most 100.
    searchTasks(query: string): Task[] {
      const text = query.trim()
      if (!text) return []
      // % and _ are wildcards in LIKE; escape them so they match themselves.
      const pattern = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
      const rows = db
        .prepare(
          `SELECT * FROM task
            WHERE title LIKE @pattern ESCAPE '\\' OR notes LIKE @pattern ESCAPE '\\'
            ORDER BY day IS NOT NULL, day DESC, start_min IS NULL, start_min LIMIT 100`
        )
        .all({ pattern }) as TaskRow[]
      return rows.map(toTask)
    },

    // Finished tasks, most recently ticked off first. At most 200.
    getDoneTasks(): Task[] {
      const rows = db
        .prepare('SELECT * FROM task WHERE done_at IS NOT NULL ORDER BY done_at DESC LIMIT 200')
        .all() as TaskRow[]
      return rows.map(toTask)
    },

    addTask(input: NewTaskInput): void {
      db.prepare(
        'INSERT INTO task (id, title, day, notes, start_min, end_min) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(
        randomUUID(),
        input.title,
        input.day ?? null,
        input.notes ?? null,
        input.start ?? null,
        input.end ?? null
      )
    },

    // Replaces the editable fields. Done state is left alone. A done task keeps
    // its day if the date is cleared, so it doesn't vanish from the Done List
    updateTask(id: string, input: NewTaskInput): Task | undefined {
      const before = rowOf(id)
      db.prepare(
        `UPDATE task SET
                title = @title,
                notes = @notes,
                start_min = @start,
                end_min = @end,
                day = CASE WHEN @day IS NULL AND done_at IS NOT NULL THEN day ELSE @day END
            WHERE id = @id`
      ).run({
        id,
        title: input.title,
        day: input.day ?? null,
        notes: input.notes ?? null,
        start: input.start ?? null,
        end: input.end ?? null
      })
      return before && toTask(before)
    },

    // done_at is milliseconds (Date.now()). Completing a task with no day files it
    // under today, so it stays visible in the Done list instead of vanishing
    toggleTask(id: string): Task | undefined {
      const before = rowOf(id)
      db.prepare(
        `Update task SET
                    day = CASE WHEN done_at IS NULL THEN COALESCE(day, date('now', 'localtime')) ELSE day END, 
                    done_at = CASE WHEN done_at IS NULL THEN ? ELSE NULL END 
                WHERE id = ?`
      ).run(Date.now(), id)
      return before && toTask(before)
    },

    deleteTask(id: string): Task | undefined {
      const before = rowOf(id)
      if (before) deleted.set(id, before)
      db.transaction(() => {
        db.prepare(
          `INSERT OR IGNORE INTO dismissed (connection_id, external_id)
            SELECT connection_id, external_id FROM task
              WHERE id = ? AND connection_id IS NOT NULL AND external_id IS NOT NULL`
        ).run(id)
        db.prepare('DELETE FROM task WHERE id = ?').run(id)
      })()
      return before && toTask(before)
    },

    restoreTask(task: Task): void {
      const row = deleted.get(task.id)
      db.transaction(() => {
        if (row && !rowOf(task.id)) {
          const columns = Object.keys(row)
          db.prepare(
            `INSERT INTO task (${columns.join(', ')})
              VALUES (${columns.map((c) => `@${c}`).join(', ')})`
          ).run(row)
          // Not dismissed any more, so Canavs keeps it up to date again.
          db.prepare('DELETE FROM dismissed WHERE connection_id = ? AND external_id = ?').run(
            row.connection_id,
            row.external_id
          )
          deleted.delete(task.id)
        }
        db.prepare(
          `UPDATE task SET title = @title, notes = @notes, day = @day,
                  start_min = @start, end_min = @end, done_at = @doneAt
            WHERE id = @id`
        ).run({
          id: task.id,
          title: task.title,
          notes: task.notes ?? null,
          day: task.day ?? null,
          start: task.start ?? null,
          end: task.end ?? null,
          doneAt: task.doneAt ?? null
        })
      })()
    }
  }
}
