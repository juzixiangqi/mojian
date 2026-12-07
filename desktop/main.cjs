/**
 * 墨鉴桌面壳：启动本地 FastAPI 后端，再用本地静态服务托管前端。
 *
 * 前端构建时写入 VITE_API_BASE=http://127.0.0.1:8600；后端 CORS 只放行
 * http://127.0.0.1:5173，因此桌面壳固定用 5173 托管 dist，避免改业务代码。
 */
const { app, BrowserWindow, Menu, dialog, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const { spawn } = require('node:child_process')

const WEB_PORT = 5173
const BACKEND_PORT = 8600
const isPackaged = app.isPackaged
const projectRoot = path.join(__dirname, '..')

let mainWindow = null
let backendProcess = null
let staticServer = null
let quitting = false

/** @type {{ webDir: string, backendExe: string | null, backendPython: string | null, pluginsDir: string, configTemplate: string }} */
const paths = {
  webDir: isPackaged ? path.join(process.resourcesPath, 'web') : path.join(projectRoot, 'dist'),
  backendExe: isPackaged
    ? path.join(process.resourcesPath, 'backend', 'mojian-server.exe')
    : path.join(projectRoot, 'build', 'backend', 'mojian-server', 'mojian-server.exe'),
  backendPython: path.join(projectRoot, 'server', '.venv', 'Scripts', 'python.exe'),
  pluginsDir: isPackaged ? path.join(process.resourcesPath, 'plugins') : path.join(projectRoot, 'plugins'),
  configTemplate: isPackaged
    ? path.join(process.resourcesPath, 'backend', 'config.default.yaml')
    : path.join(projectRoot, 'desktop', 'config.default.yaml'),
}

const userDataDir = app.getPath('userData')
const dataDir = path.join(userDataDir, 'data')
const logDir = path.join(userDataDir, 'logs')
const configPath = path.join(userDataDir, 'config.yaml')
const dbPath = path.join(dataDir, 'moJian.db')

function prepareUserData() {
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(logDir, { recursive: true })
  if (!fs.existsSync(configPath) && fs.existsSync(paths.configTemplate)) {
    fs.copyFileSync(paths.configTemplate, configPath)
  }
}

function logStream() {
  return fs.createWriteStream(path.join(logDir, 'backend.log'), { flags: 'a' })
}

function probe(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      res.resume()
      resolve(res.statusCode === 200)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
  })
}

async function waitForBackend(timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await probe(`http://127.0.0.1:${BACKEND_PORT}/openapi.json`)) return true
    if (backendProcess && backendProcess.exitCode !== null) return false
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return false
}

function startBackend() {
  const env = {
    ...process.env,
    MOJIAN_CONFIG: process.env.MOJIAN_CONFIG || configPath,
    MOJIAN_DB_PATH: process.env.MOJIAN_DB_PATH || dbPath,
    MOJIAN_PLUGINS_DIR: process.env.MOJIAN_PLUGINS_DIR || paths.pluginsDir,
    PYTHONUNBUFFERED: '1',
  }
  const out = logStream()
  const useExe = fs.existsSync(paths.backendExe)
  const command = useExe ? paths.backendExe : paths.backendPython
  const args = useExe ? [] : ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT)]
  const cwd = useExe ? userDataDir : path.join(projectRoot, 'server')

  if (!fs.existsSync(command)) {
    throw new Error(`找不到后端可执行文件：${command}`)
  }

  backendProcess = spawn(command, args, {
    cwd,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  backendProcess.stdout.pipe(out)
  backendProcess.stderr.pipe(out)
  backendProcess.on('exit', (code) => {
    if (!quitting) {
      dialog.showErrorBox('后端已退出', `墨鉴后端进程异常退出（code=${code}）。\n日志：${path.join(logDir, 'backend.log')}`)
    }
  })
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    staticServer = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0])
      const relative = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '')
      const candidate = path.join(paths.webDir, relative)
      const filePath = fs.existsSync(candidate) && fs.statSync(candidate).isFile()
        ? candidate
        : path.join(paths.webDir, 'index.html')
      fs.readFile(filePath, (error, content) => {
        if (error) {
          res.writeHead(500)
          res.end('前端资源读取失败')
          return
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' })
        res.end(content)
      })
    })
    staticServer.on('error', reject)
    staticServer.listen(WEB_PORT, '127.0.0.1', () => resolve())
  })
}

function stopBackend() {
  if (!backendProcess || backendProcess.pid === undefined) return
  const pid = backendProcess.pid
  backendProcess = null
  try {
    spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true })
  } catch {
    // 忽略：进程可能已退出
  }
}

function buildMenu() {
  return Menu.buildFromTemplate([
    {
      label: '文件',
      submenu: [
        { label: '打开数据目录', click: () => void shell.openPath(userDataDir) },
        { label: '打开后端日志', click: () => void shell.openPath(path.join(logDir, 'backend.log')) },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
      ],
    },
  ])
}

async function boot() {
  prepareUserData()
  if (!fs.existsSync(paths.webDir)) {
    throw new Error(`找不到前端构建产物：${paths.webDir}\n请先执行 vite build。`)
  }
  try {
    await startStaticServer()
  } catch (error) {
    throw new Error(
      `无法在 127.0.0.1:${WEB_PORT} 启动前端服务：${error.message}\n` +
        '如果该端口被占用（例如正在运行 vite dev），请关闭后重试。'
    )
  }
  startBackend()
  const ready = await waitForBackend()
  if (!ready) {
    throw new Error(`后端未在预期时间内就绪。\n日志：${path.join(logDir, 'backend.log')}`)
  }

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    title: '墨鉴',
    backgroundColor: '#f6f2ea',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  await mainWindow.loadURL(`http://127.0.0.1:${WEB_PORT}/`)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(buildMenu())
    try {
      await boot()
    } catch (error) {
      dialog.showErrorBox('墨鉴启动失败', String(error && error.stack ? error.stack : error))
      quitting = true
      stopBackend()
      app.quit()
    }
  })

  app.on('before-quit', () => {
    quitting = true
    stopBackend()
    if (staticServer) staticServer.close()
  })

  app.on('window-all-closed', () => {
    app.quit()
  })
}
