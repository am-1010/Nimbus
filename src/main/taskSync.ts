import { toEventPlace, type EventPlace, type GoogleEvent, type TimedTask } from './google'
import { fingerprint, type TaskLink } from './pushStore'

// Works out what to change on each side when tasks are copied to Google
// Calendar. Pure functions, so they are easy to test; connections.ts carries
// the changes out.

/** Edits made in Google to bring into the app. */
export interface Pull {
  /** Tasks to move to where their event now is (undefined: deleted in Google, so the time goes). */
  moves: { taskId: string; place: EventPlace | undefined; link: TaskLink }[]
  /** Links to forget, because their event is gone from Google. */
  forget: string[]
}

/**
 * Compares the app's calendar in Google with what the app last sent. An event
 * whose etag changes was edited in Google. If its task wasn't changed in the
 * app since, the task follows the event; otherwise the app's version wins and
 * is sent again.
 */
export function planPull(
  links: TaskLink[],
  events: GoogleEvent[],
  tasks: Map<string, TimedTask>
): Pull {
  const byId = new Map(events.map((e) => [e.id, e]))
  const pull: Pull = { moves: [], forget: [] }
  for (const link of links) {
    const event = byId.get(link.eventId)
    // Gone for good from Google. Sending it again (if the task still has a time) makes a new one.
    if (!event) {
      pull.forget.push(link.taskId)
      continue
    }
    if (event.etag === link.etag) continue
    const task = tasks.get(link.taskId)
    const changedHere = !task || fingerprint(task) !== link.fingerprint
    if (changedHere) {
      // The app wins. A deleted event can't be changed, so a new one is made instead.
      if (event.status === 'cancelled') pull.forget.push(link.taskId)
      continue
    }
    const place = toEventPlace(event)
    if (!place) {
      pull.moves.push({ taskId: link.taskId, place: undefined, link })
      pull.forget.push(link.taskId)
      continue
    }
    const moved = { ...task, title: place.title, day: place.day }
    pull.moves.push({
      taskId: link.taskId,
      place,
      // Recorded as already sent, so the next push doesn't send it straight back.
      link: {
        ...link,
        etag: event.etag,
        fingerprint:
          place.start != null ? fingerprint({ ...moved, start: place.start, end: place.end }) : ''
      }
    })
  }
  return pull
}

/** Changes to send to Google. */
export interface Push {
  insert: TimedTask[]
  patch: { task: TimedTask; link: TaskLink }[]
  /** Events whose task was ticked, deleted, lost its time, or moved out of range. */
  remove: TaskLink[]
}

/** Compares the tasks that should be in Google with what was last sent. */
export function planPush(tasks: TimedTask[], links: TaskLink[]): Push {
  const byTask = new Map(links.map((l) => [l.taskId, l]))
  const wanted = new Set(tasks.map((t) => t.id))
  const push: Push = { insert: [], patch: [], remove: [] }
  for (const task of tasks) {
    const link = byTask.get(task.id)
    if (!link) push.insert.push(task)
    else if (fingerprint(task) !== link.fingerprint) push.patch.push({ task, link })
  }
  for (const link of links) if (!wanted.has(link.taskId)) push.remove.push(link)
  return push
}
