const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const isDev = Boolean(process.env.VITE_DEV_URL);
let mainWindow = null;
let apiHandle = null;

async function startApi() {
  if (isDev) return '';
  const entry = path.join(__dirname, '..', 'dist-server', 'index.js');
  const mod = await import(pathToFileURL(entry).href);
  apiHandle = await mod.startServer(Number(process.env.HOSHINO_PORT || 54321));
  return `http://127.0.0.1:${apiHandle.port}`;
}

function createWindow(baseUrl) {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1040,
    minHeight: 700,
    show: false,
    frame: false,
    backgroundColor: '#f8f4f7',
    title: 'Hoshino Launcher',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (process.env.HOSHINO_HIDDEN !== '1') mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) {
    mainWindow.loadURL(process.env.VITE_DEV_URL);
  } else {
    mainWindow.loadURL(baseUrl || 'http://127.0.0.1:54321');
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.on('win:minimize', () => mainWindow?.minimize());
ipcMain.on('win:maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.on('win:close', () => mainWindow?.close());
ipcMain.on('app:quit', () => app.quit());

app.whenReady().then(async () => {
  if (app.isPackaged && !process.env.HOSHINO_DATA_DIR) {
    process.env.HOSHINO_DATA_DIR = path.join(app.getPath('userData'), 'data');
  }
  let baseUrl = '';
  try {
    baseUrl = await startApi();
  } catch (err) {
    console.error('[hoshino] 后端启动失败', err);
  }
  createWindow(baseUrl);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(baseUrl);
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  apiHandle?.close?.().catch(() => {});
});
