import { Router } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, defaultSettings, gamePaths, getSettings, saveSettings } from '../config.js';
import { listJava } from '../minecraft/java.js';
import { cancelTask, getTask, getTaskLogs, listTasks } from '../events.js';
import { checkForUpdate, currentVersion, installUpdate, startUpdateDownload } from '../update.js';
import type { Settings, SystemInfo } from '../../shared/types.js';

export const systemRouter = Router();

systemRouter.get('/settings', (_req, res) => {
  res.json(getSettings());
});

systemRouter.put('/settings', (req, res) => {
  const patch = (req.body || {}) as Partial<Settings>;
  const allowed: (keyof Settings)[] = [
    'gameDir',
    'javaPath',
    'memoryMB',
    'jvmArgs',
    'downloadSource',
    'cfApiKey',
    'playerName',
    'themeColor',
    'themeMode',
    'homeBackground',
    'homeBackgroundOpacity',
    'versionIsolation',
    'autoRepairFiles',
    'language',
    'updateFeed',
    'autoCheckUpdate',
  ];
  const clean: Partial<Settings> = {};
  for (const key of allowed) {
    if (key in patch) (clean as Record<string, unknown>)[key] = patch[key];
  }
  if (clean.gameDir) {
    clean.gameDir = path.resolve(clean.gameDir);
    fs.mkdirSync(clean.gameDir, { recursive: true });
  }
  if (clean.playerName !== undefined) {
    clean.playerName = String(clean.playerName).trim().slice(0, 16) || 'Steve';
  }
  if (clean.homeBackground !== undefined) {
    const name = path.basename(String(clean.homeBackground || '').trim());
    if (name && !/^[A-Za-z0-9._-]+$/.test(name)) {
      return res.status(400).json({ error: '背景图片文件名无效' });
    }
    if (name && !fs.existsSync(path.join(DATA_DIR, 'home', name))) {
      return res.status(400).json({ error: '背景图片不存在，请重新选择图片' });
    }
    clean.homeBackground = name;
  }
  if (clean.homeBackgroundOpacity !== undefined) {
    const opacity = Number(clean.homeBackgroundOpacity);
    clean.homeBackgroundOpacity = Number.isFinite(opacity) ? Math.max(0.05, Math.min(0.95, opacity)) : 0.45;
  }
  if (clean.autoRepairFiles !== undefined) clean.autoRepairFiles = Boolean(clean.autoRepairFiles);
  if (clean.downloadSource && !['auto', 'official', 'bmclapi'].includes(clean.downloadSource)) {
    clean.downloadSource = 'auto';
  }
  res.json(saveSettings(clean));
});

systemRouter.post('/settings/reset', (_req, res) => {
  res.json(saveSettings(defaultSettings()));
});

systemRouter.get('/system/info', (_req, res) => {
  const info: SystemInfo = {
    platform: process.platform,
    arch: process.arch,
    totalMemMB: Math.round(os.totalmem() / 1024 / 1024),
    freeMemMB: Math.round(os.freemem() / 1024 / 1024),
    appVersion: currentVersion(),
    dataDir: DATA_DIR,
    gameDir: gamePaths().gameDir,
    java: listJava(),
    cpu: os.cpus()[0]?.model?.trim() || os.arch(),
  };
  res.json(info);
});

systemRouter.get('/java', (req, res) => {
  res.json(listJava(req.query.force === '1'));
});

systemRouter.get('/tasks', (_req, res) => {
  res.json(listTasks());
});

systemRouter.get('/tasks/:id', (req, res) => {
  const task = getTask(req.params.id);
  if (!task) {
    res.status(404).json({ error: '任务不存在或已过期' });
    return;
  }
  res.json({ ...task.info, progress: { ...task.info.progress } });
});

systemRouter.get('/tasks/:id/logs', (req, res) => {
  res.json(getTaskLogs(req.params.id));
});

systemRouter.post('/tasks/:id/cancel', (req, res) => {
  res.json({ ok: cancelTask(req.params.id) });
});

systemRouter.post('/system/open-folder', (req, res) => {
  const target = String(req.body?.path || '');
  if (!target) return res.status(400).json({ error: '缺少路径' });
  const resolved = path.resolve(target);
  const allowedRoots = [gamePaths().gameDir, DATA_DIR, getSettings().gameDir].map((p) =>
    path.resolve(p).toLowerCase()
  );
  const lower = resolved.toLowerCase();
  if (!allowedRoots.some((root) => lower === root || lower.startsWith(root + path.sep))) {
    return res.status(403).json({ error: '只能打开启动器目录内的文件夹' });
  }
  if (!fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, { recursive: true });
  }
  try {
    const child = spawn('explorer.exe', [resolved], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch {
    return res.status(500).json({ error: '无法打开文件夹' });
  }
  res.json({ ok: true });
});

systemRouter.get('/update/check', async (req, res) => {
  try {
    const feed = String(req.query.feed || getSettings().updateFeed || '').trim();
    res.json(await checkForUpdate(feed));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

systemRouter.post('/update/download', (req, res) => {
  try {
    const url = String(req.body?.url || '').trim();
    const name = String(req.body?.name || '').trim() || 'HoshinoLauncher-update.exe';
    if (!url) return res.status(400).json({ error: '缺少更新下载地址' });
    res.json(startUpdateDownload(url, name));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

systemRouter.post('/update/install', (req, res) => {
  try {
    res.json(installUpdate(String(req.body?.path || '')));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
