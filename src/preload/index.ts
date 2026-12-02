import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { NewTaskInput, Task } from '../shared/types'

// Custom APIs for renderer
const api = {
  ping: () => ipcRenderer.invoke('app:ping'),
  getTasks: (day: string) => ipcRenderer.invoke('tasks:get', day),
  getUpcomingTasks: (day: string) => ipcRenderer.invoke('tasks:upcoming', day),
  getOverdueTasks: (day: string) => ipcRenderer.invoke('tasks:overdue', day),
  addTask: (input: NewTaskInput) => ipcRenderer.invoke('tasks:add', input),
  getTasksForRange: (from: string, to: string) => ipcRenderer.invoke('tasks:range', from, to),
  searchTasks: (query: string) => ipcRenderer.invoke('tasks:search', query),
  getDoneTasks: () => ipcRenderer.invoke('tasks:done'),
  updateTask: (id: string, input: NewTaskInput) => ipcRenderer.invoke('tasks:update', id, input),
  toggleTask: (id: string) => ipcRenderer.invoke('tasks:toggle', id),
  deleteTask: (id: string) => ipcRenderer.invoke('tasks:delete', id),
  restoreTask: (task: Task) => ipcRenderer.invoke('tasks:restore', task),
  getEventsForRange: (from: string, to: string) => ipcRenderer.invoke('events:range', from, to),
  listConnections: () => ipcRenderer.invoke('connections:list'),
  removeConnection: (id: string) => ipcRenderer.invoke('connections:remove', id),
  addSampleCalendar: () => ipcRenderer.invoke('connections:sample'),
  syncConnections: () => ipcRenderer.invoke('connections:sync'),
  connectGoogle: () => ipcRenderer.invoke('google:connect'),
  reconnectGoogle: (id: string) => ipcRenderer.invoke('google:reconnect', id),
  cancelGoogleSignIn: () => ipcRenderer.invoke('google:cancel'),
  connectCanvas: (link: string) => ipcRenderer.invoke('canvas:connect', link),
  setTasksInGoogle: (id: string, on: boolean) => ipcRenderer.invoke('google:tasks', id, on)
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
