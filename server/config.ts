import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { Settings } from '../shared/types.js';

const APP_NAME = 'HoshinoLauncher';

/** Data dir: env override, else ./data in the project / app folder, else AppData. */
export function resolveDataDir(): string {
  if (process.env.HOSHINO_DATA_DIR) return path.resolve(process.env.HOSHINO_DATA_DIR);
  const local = path.join(process.cwd(), 'data');
  try {
    fs.mkdirSync(local, { recursive: true });
    return local;
  } catch {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const dir = path.join(appData, APP_NAME);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
}

export const DATA_DIR = resolveDataDir();
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

export function defaultSettings(): Settings {
  return {
    gameDir: path.join(DATA_DIR, 'minecraft'),
    javaPath: '',
    memoryMB: 4096,
    jvmArgs: '',
    downloadSource: 'auto',
    cfApiKey: '',
    playerName: 'Steve',
    themeColor: '#C2547C',
    themeMode: 'light',
    homeBackground: '',
    homeBackgroundOpacity: 0.45,
    versionIsolation: true,
    autoRepairFiles: true,
    language: 'zh-CN',
    updateFeed: 'Notzhangjh/hoshino-launcher',
    autoCheckUpdate: true,
  };
}

let cached: Settings | null = null;

export function getSettings(): Settings {
  if (cached) return cached;
  const def = defaultSettings();
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) as Partial<Settings>;
    cached = { ...def, ...raw };
  } catch {
    cached = def;
  }
  return cached;
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const previous = getSettings();
  const next = { ...previous, ...patch };
  if (typeof next.memoryMB !== 'number' || !Number.isFinite(next.memoryMB)) next.memoryMB = 4096;
  next.memoryMB = Math.max(512, Math.min(65536, Math.round(next.memoryMB)));
  const opacity = Number(next.homeBackgroundOpacity);
  next.homeBackgroundOpacity = Number.isFinite(opacity) ? Math.max(0.05, Math.min(0.95, opacity)) : 0.45;
  cached = next;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  if (previous.homeBackground && previous.homeBackground !== next.homeBackground) {
    const oldName = path.basename(previous.homeBackground);
    if (/^[A-Za-z0-9._-]+$/.test(oldName)) {
      try {
        fs.rmSync(path.join(DATA_DIR, 'home', oldName), { force: true });
      } catch {
        /* stale background files are harmless */
      }
    }
  }
  return next;
}

export function gamePaths() {
  const s = getSettings();
  const gameDir = s.gameDir;
  return {
    gameDir,
    versionsDir: path.join(gameDir, 'versions'),
    librariesDir: path.join(gameDir, 'libraries'),
    assetsDir: path.join(gameDir, 'assets'),
    javaDir: path.join(DATA_DIR, 'java'),
    cacheDir: path.join(DATA_DIR, 'cache'),
    logsDir: path.join(DATA_DIR, 'logs'),
  };
}

export function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function versionDir(id: string) {
  return path.join(gamePaths().versionsDir, id);
}

export function versionJsonPath(id: string) {
  return path.join(versionDir(id), `${id}.json`);
}

export function versionJarPath(id: string) {
  return path.join(versionDir(id), `${id}.jar`);
}

export function instanceSubDir(id: string, sub: string) {
  return path.join(versionDir(id), sub);
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(file: string, value: unknown) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}
