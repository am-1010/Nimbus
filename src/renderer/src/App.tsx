import { useCallback, useEffect, useRef, useState } from 'react'
import TodayView from './TodayView'
import { UndoToast } from './UndoToast'
import { addDays, localDay, startOfWeek } from './day'
import { isTyping } from './keys'
import type { CalendarEvent, Connection, Task } from '../../shared/types'

/** How long the Undo bar stays after a change. */
const UNDO_MS = 8000

function App(): React.JSX.Element {
  // The current time, so the "now" line on the timeline stays live.
  const [now, setNow] = useState(() => {
    const d = new Date()
    return d.getHours() * 60 + d.getMinutes()
  })

  const [tasks, setTasks] = useState<Task[]>([])
  const [upcoming, setUpcoming] = useState<Task[]>([])
  const [overdue, setOverdue] = useState<Task[]>([])
  const [done, setDone] = useState<Task[]>([])
  const [view, setView] = useState<'today' | 'week' | 'search' | 'account'>('today')
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date()))
  const [week, setWeek] = useState<Task[]>([])
  const [todayEvents, setTodayEvents] = useState<CalendarEvent[]>([])
  const [weekEvents, setWeekEvents] = useState<CalendarEvent[]>([])
  const [connections, setConnections] = useState<Connection[]>([])

  const load = useCallback((): Promise<void> => {
    const today = localDay(new Date())
    return Promise.all([
      window.api.getTasks(today),
      window.api.getUpcomingTasks(today),
      window.api.getOverdueTasks(today),
      // Starts a day early so a block that runs past midnight into Monday is included.
      window.api.getTasksForRange(
        localDay(addDays(weekStart, -1)),
        localDay(addDays(weekStart, 6))
      ),
      window.api.getDoneTasks()
    ])
      .then(([todayTasks, upcomingTasks, overdueTasks, weekTasks, doneTasks]) => {
        setTasks(todayTasks)
        setUpcoming(upcomingTasks)
        setOverdue(overdueTasks)
        setWeek(weekTasks)
        setDone(doneTasks)
      })
      .catch((err) => console.error('Failed to load tasks', err))
  }, [weekStart])

  // Calendar events and connections. Loaded apart from tasks, so a calendar
  // problem never stops the task list from loading.
  const loadCalendars = useCallback((): Promise<void> => {
    const today = new Date()
    return Promise.all([
      // From yesterday, so a late event running past midnight shows on today.
      window.api.getEventsForRange(localDay(addDays(today, -1)), localDay(today)),
      window.api.getEventsForRange(
        localDay(addDays(weekStart, -1)),
        localDay(addDays(weekStart, 6))
      ),
      window.api.listConnections()
    ])
      .then(([todayList, weekList, connectionList]) => {
        setTodayEvents(todayList)
        setWeekEvents(weekList)
        setConnections(connectionList)
      })
      .catch((err) => console.error('Failed to load calendars', err))
  }, [weekStart])

  // Fetches the latest events from Google, then shows them. Errors are saved on
  // the connection and shown on the COnnections page.
  const syncCalendars = useCallback(
    (): Promise<void> =>
      window.api
        .syncConnections()
        .then(() => Promise.all([load(), loadCalendars()]))
        .then(() => undefined),
    [load, loadCalendars]
  )

  const searchTasks = useCallback((query: string) => window.api.searchTasks(query), [])

  // The last change that can be undone: the task as it was before, and what the
  // Undo bar says. Only one at a time; a newer change replaces it.
  const [undo, setUndo] = useState<{ label: string; task: Task } | null>(null)
  const remember = (label: string, before: Task | undefined): void => {
    if (before) setUndo({ label: `${label} “${before.title}”`, task: before })
  }
  const undoLast = useCallback((): void => {
    if (!undo) return
    setUndo(null)
    window.api
      .restoreTask(undo.task)
      .then(load)
      .catch((err) => console.error('Failed to undo', err))
  }, [undo, load])

  // The bar goes away by itself after a few seconds.
  useEffect(() => {
    if (!undo) return
    const id = setTimeout(() => setUndo(null), UNDO_MS)
    return () => clearTimeout(id)
  }, [undo])

  // ⌘Z ndoes it while the bar shows. In a text field, ⌘Z undoes typing instead.
  useEffect(() => {
    if (!undo) return
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return
      if (isTyping(e.target)) return
      e.preventDefault()
      undoLast()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, undoLast])

  // Runs at startup, and again whenever the week view moves to another week.
  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    void loadCalendars()
  }, [loadCalendars])

  // Syncs at startup and every 15 minutes while the app is open. Reads
  // syncCalendars through a ref, so moving to another week doesn't sync again.
  const syncCalendarsRef = useRef(syncCalendars)
  useEffect(() => {
    syncCalendarsRef.current = syncCalendars
  }, [syncCalendars])
  useEffect(() => {
    const sync = (): void => {
      syncCalendarsRef.current().catch((err) => console.error('Failed to sync calendars', err))
    }
    sync()
    const id = setInterval(sync, 15 * 60_000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    const id = setInterval(() => {
      const d = new Date()
      setNow(d.getHours() * 60 + d.getMinutes())
    }, 30_000)
    return () => clearInterval(id)
  }, [])

  return (
    <>
      <TodayView
        date={new Date()}
        tasks={tasks}
        upcoming={upcoming}
        overdue={overdue}
        week={week}
        events={todayEvents}
        weekEvents={weekEvents}
        connections={connections}
        onRemoveConnection={(id) =>
          window.api
            .removeConnection(id)
            .then(loadCalendars)
            .catch((err) => console.error('Failed to remove connection', err))
        }
        onConnectGoogle={() => window.api.connectGoogle().then(loadCalendars)}
        onReconnectConnection={(id) => window.api.reconnectGoogle(id).then(loadCalendars)}
        onCancelSignIn={() => void window.api.cancelGoogleSignIn()}
        onSyncConnections={syncCalendars}
        onConnectCanvas={(link) =>
          window.api
            .connectCanvas(link)
            .then(() => Promise.all([load(), loadCalendars()]))
            .then(() => undefined)
        }
        onTasksInGoogle={(id, on) =>
          window.api
            .setTasksInGoogle(id, on)
            .then(() => Promise.all([load(), loadCalendars()]))
            .then(() => undefined)
        }
        onAddSampleCalendar={
          // The Sample calendar only exists while developing (npm run dev).
          import.meta.env.DEV
            ? () =>
                window.api
                  .addSampleCalendar()
                  .then(loadCalendars)
                  .catch((err) => console.error('Failed to add sample calendar', err))
            : undefined
        }
        done={done}
        onSearch={searchTasks}
        weekStart={weekStart}
        onChangeWeek={setWeekStart}
        activeNav={view}
        onNavigate={(key) => {
          setView(key)
        }}
        counts={{
          today: tasks.filter((task) => !task.done).length,
          overdue: overdue.length,
          inbox: 0,
          upcoming: upcoming.filter((task) => !task.done).length
        }}
        nowMinutes={now}
        // No .catch here on purpose: the error goes back to the form so it can show it.
        onNewTask={(input) => window.api.addTask(input).then(load)}
        onUpdateTask={(id, input) => window.api.updateTask(id, input).then(load)}
        onMoveTask={(id, input) =>
          window.api
            .updateTask(id, input)
            .then((before) => {
              const resized = before?.day === input.day && before?.start === input.start
              remember(resized ? 'Resized' : 'Moved', before)
              return load()
            })
            .catch((err) => console.error('Failed to move task', err))
        }
        onToggleTask={(id) =>
          window.api
            .toggleTask(id)
            .then((before) => {
              remember(before?.done ? 'Reopened' : 'Ticked off', before)
              return load()
            })
            .catch((err) => console.error('Failed to update task', err))
        }
        onDeleteTask={(id) =>
          window.api
            .deleteTask(id)
            .then((before) => {
              remember('Deleted', before)
              return load()
            })
            .catch((err) => console.error('Failed to delete task', err))
        }
      />
      {undo && <UndoToast label={undo.label} onUndo={undoLast} onClose={() => setUndo(null)} />}
    </>
  )
}

export default App
