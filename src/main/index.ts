import { app, shell, BrowserWindow, ipcMain } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import {
  getTasksForDay,
  getUpcomingTasks,
  getOverdueTasks,
  getTasksForRange,
  searchTasks,
  getDoneTasks,
  addTask,
  updateTask,
  toggleTask,
  deleteTask,
  eventStore,
  restoreTask
} from './db'
import { addSampleCalendar } from './sampleCalendar'
import {
  cancelGoogleSignIn,
  connectCanvas,
  connectGoogle,
  listConnections,
  reconnectGoogle,
  removeConnection,
  setTasksInGoogle,
  syncAll,
  tasksChanged
} from './connections'
import type { NewTaskInput, Task } from '../shared/types'

function createWindow(): void {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() => {
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.am1010.nimbus')

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // IPC test
  ipcMain.on('ping', () => console.log('pong'))
  ipcMain.handle('app:ping', () => 'pong from main')
  ipcMain.handle('tasks:get', (_event, day: string) => getTasksForDay(day))
  ipcMain.handle('tasks:upcoming', (_event, day: string) => getUpcomingTasks(day))
  ipcMain.handle('tasks:overdue', (_event, day: string) => getOverdueTasks(day))
  ipcMain.handle('tasks:add', (_event, input: NewTaskInput) => {
    addTask(input)
    tasksChanged()
  })
  ipcMain.handle('tasks:range', (_event, from: string, to: string) => getTasksForRange(from, to))
  ipcMain.handle('tasks:update', (_event, id: string, input: NewTaskInput) => {
    const before = updateTask(id, input)
    tasksChanged()
    return before
  })
  ipcMain.handle('tasks:search', (_event, query: string) => searchTasks(query))
  ipcMain.handle('tasks:done', () => getDoneTasks())
  ipcMain.handle('tasks:toggle', (_event, id: string) => {
    const before = toggleTask(id)
    tasksChanged()
    return before
  })
  ipcMain.handle('tasks:delete', (_event, id: string) => {
    const before = deleteTask(id)
    tasksChanged()
    return before
  })
  ipcMain.handle('tasks:restore', (_event, task: Task) => {
    restoreTask(task)
    tasksChanged()
  })
  ipcMain.handle('events:range', (_event, from: string, to: string) =>
    eventStore.getEventsForRange(from, to)
  )
  ipcMain.handle('connections:list', () => listConnections())
  ipcMain.handle('connections:remove', (_event, id: string) => removeConnection(id))
  ipcMain.handle('connections:sync', () => syncAll())
  ipcMain.handle('google:connect', () => connectGoogle())
  ipcMain.handle('google:reconnect', (_event, id: string) => reconnectGoogle(id))
  ipcMain.handle('google:cancel', () => cancelGoogleSignIn())
  ipcMain.handle('google:tasks', (_event, id: string, on: boolean) => setTasksInGoogle(id, on))
  ipcMain.handle('canvas:connect', (_event, link: string) => connectCanvas(link))
  // Made-up events for trying the app out. Only while developing (npm run dev).
  if (is.dev) ipcMain.handle('connections:sample', () => addSampleCalendar(eventStore))

  createWindow()

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
