/**
 * Game file completeness checks.
 *
 * PCL2 runs this before every launch and exposes a manual "补全文件" action:
 * the client jar and libraries are checked by size/SHA1, the asset index is
 * downloaded, and every asset object is checked by its hash.  The manual run
 * also forces a fresh asset index and hashes every asset; the automatic run
 * only checks that assets exist so a launch is not blocked by a long scan.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createTask, TaskCancelledError } from '../events.js';
import type { Task } from '../events.js';
import { downloadFile, runPool, sha1File } from '../http.js';
import { gamePaths, versionJarPath } from '../config.js';
import { resolveLibraries, type VersionJson } from './versionJson.js';
import { resolveVersion } from './versionStore.js';

export interface FileCheckProgress {
  phase: 'check' | 'download';
  /** Overall progress across the whole repair, 0-100. */
  percent: number;
  current: number;
  total: number;
  label: string;
  detail?: string;
}

export interface FileCheckOptions {
  /** Manual repair: hash assets and force a fresh asset index. */
  full?: boolean;
  onProgress?: (progress: FileCheckProgress) => void;
  /** Called before each file operation so a manual task can be cancelled. */
  shouldCancel?: () => void;
}

export interface FileCheckResult {
  mode: 'quick' | 'full';
  checked: number;
  missing: number;
  downloaded: number;
}

interface FileEntry {
  dest: string;
  url?: string;
  sha1?: string;
  size?: number;
  label: string;
  /** false for the quick launch check: a non-empty file is enough. */
  verify: boolean;
  /** Force a fresh copy even when the existing file is valid. */
  force?: boolean;
}

const CHECK_CONCURRENCY = 8;
const DOWNLOAD_CONCURRENCY = 8;
const DOWNLOAD_TIMEOUT = 5 * 60_000;

function report(options: FileCheckOptions, progress: FileCheckProgress) {
  try {
    options.onProgress?.(progress);
  } catch {
    /* progress reporting must never break a repair */
  }
}

function checkCancelled(options: FileCheckOptions) {
  if (options.shouldCancel?.()) throw new TaskCancelledError();
}

function mavenLabel(dest: string): string {
  return path.basename(dest);
}

function libraryEntries(json: VersionJson): FileEntry[] {
  const paths = gamePaths();
  const entries: FileEntry[] = [];
  const seen = new Set<string>();
  for (const resolved of resolveLibraries(json, paths.librariesDir)) {
    for (const download of [resolved.download, resolved.nativeDownload]) {
      if (!download) continue;
      const key = path.resolve(download.dest).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        dest: download.dest,
        url: download.url,
        sha1: download.sha1,
        size: download.size,
        label: mavenLabel(download.dest),
        verify: true,
      });
    }
  }
  return entries;
}

function clientEntry(versionId: string, json: VersionJson): FileEntry | null {
  const client = json.downloads?.client;
  const dest = versionJarPath(versionId);
  if (!client?.url) {
    // Custom/loader versions may have a jar but no downloads entry; the
    // caller checks whether the jar already exists in that case.
    return null;
  }
  return {
    dest,
    url: client.url,
    sha1: client.sha1,
    size: client.size,
    label: `${versionId}.jar`,
    verify: true,
  };
}

function loggingEntry(json: VersionJson): FileEntry | null {
  const logging = json.logging?.client;
  if (!logging?.file?.id || !logging.file.url) return null;
  return {
    dest: path.join(gamePaths().assetsDir, 'logging', logging.file.id),
    url: logging.file.url,
    sha1: logging.file.sha1,
    size: logging.file.size,
    label: logging.file.id,
    verify: true,
  };
}

async function isUsable(entry: FileEntry): Promise<boolean> {
  try {
    const stat = await fs.promises.stat(entry.dest);
    if (!stat.isFile() || stat.size === 0) return false;
    if (entry.size && stat.size !== entry.size) return false;
    if (!entry.verify) return true;
    if (entry.sha1) {
      const actual = (await sha1File(entry.dest)).toLowerCase();
      return actual === entry.sha1.toLowerCase();
    }
    return !entry.size || stat.size === entry.size;
  } catch {
    return false;
  }
}

function downloadItem(entry: FileEntry, force = false) {
  return downloadFile(entry.url as string, entry.dest, {
    sha1: entry.sha1,
    size: entry.size,
    force,
    timeoutMs: DOWNLOAD_TIMEOUT,
    retries: 2,
  });
}

async function ensureAssetIndex(
  json: VersionJson,
  full: boolean,
  options: FileCheckOptions
): Promise<{ id: string; objects: Record<string, { hash?: string; size?: number }> } | null> {
  const info = json.assetIndex;
  if (!info?.id) return null;
  const indexPath = path.join(gamePaths().assetsDir, 'indexes', `${info.id}.json`);
  const exists = fs.existsSync(indexPath);
  let valid = exists;
  if (exists && (info.sha1 || info.size)) {
    // The index is the map for every asset, so even the quick launch check
    // verifies its declared hash when one is available.
    valid = await isUsable({
      dest: indexPath,
      url: info.url,
      sha1: info.sha1,
      size: info.size,
      label: `${info.id}.json`,
      verify: true,
    });
  }

  if (!valid || full) {
    checkCancelled(options);
    if (!info.url) {
      throw new Error(`资源索引 ${info.id}.json 缺失，版本 JSON 没有下载地址`);
    }
    report(options, {
      phase: 'download',
      percent: 4,
      current: 0,
      total: 1,
      label: full ? '正在刷新资源索引' : '正在下载资源索引',
      detail: `${info.id}.json`,
    });
    await downloadFile(info.url, indexPath, {
      sha1: info.sha1,
      size: info.size,
      force: full,
      timeoutMs: DOWNLOAD_TIMEOUT,
      retries: 2,
    });
  }

  let parsed: { objects?: Record<string, { hash?: string; size?: number }> };
  try {
    parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as typeof parsed;
  } catch (err) {
    throw new Error(`资源索引 ${info.id}.json 无法解析：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed.objects || typeof parsed.objects !== 'object') {
    throw new Error(`资源索引 ${info.id}.json 格式异常`);
  }
  return { id: info.id, objects: parsed.objects };
}

function assetEntries(
  index: { objects: Record<string, { hash?: string; size?: number }> },
  full: boolean
): FileEntry[] {
  const assetsDir = gamePaths().assetsDir;
  const entries: FileEntry[] = [];
  const seen = new Set<string>();
  for (const [name, object] of Object.entries(index.objects)) {
    const hash = object?.hash;
    if (typeof hash !== 'string' || !/^[a-f0-9]{40}$/i.test(hash)) continue;
    const normalized = hash.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    const prefix = normalized.slice(0, 2);
    entries.push({
      dest: path.join(assetsDir, 'objects', prefix, normalized),
      url: `https://resources.download.minecraft.net/${prefix}/${normalized}`,
      sha1: normalized,
      size: object.size,
      label: path.posix.basename(name),
      verify: full,
    });
  }
  return entries;
}

function progressPercent(phase: 'check' | 'download', current: number, total: number): number {
  if (total <= 0) return phase === 'check' ? 8 : 100;
  const ratio = Math.min(1, Math.max(0, current / total));
  // 8-40%: checking, 40-100%: downloading.  The index download is 0-8%.
  return phase === 'check' ? 8 + ratio * 32 : 40 + ratio * 60;
}

async function repairEntries(
  entries: FileEntry[],
  options: FileCheckOptions
): Promise<{ checked: number; missing: number; downloaded: number }> {
  let checked = 0;
  const missing: FileEntry[] = [];
  await runPool(entries, CHECK_CONCURRENCY, async (entry) => {
    checkCancelled(options);
    const usable = await isUsable(entry);
    checked++;
    if (!usable) missing.push(entry);
    report(options, {
      phase: 'check',
      percent: progressPercent('check', checked, entries.length),
      current: checked,
      total: entries.length,
      label: `正在检查游戏文件 ${checked}/${entries.length}`,
      detail: entry.label,
    });
  });

  if (!missing.length) return { checked, missing: 0, downloaded: 0 };

  let downloaded = 0;
  await runPool(missing, DOWNLOAD_CONCURRENCY, async (entry) => {
    checkCancelled(options);
    if (!entry.url) {
      throw new Error(`文件缺失且版本 JSON 没有下载地址：${entry.label}`);
    }
    report(options, {
      phase: 'download',
      percent: progressPercent('download', downloaded, missing.length),
      current: downloaded,
      total: missing.length,
      label: `正在补全游戏文件 ${downloaded}/${missing.length}`,
      detail: entry.label,
    });
    await downloadItem(entry, Boolean(entry.force));
    downloaded++;
    report(options, {
      phase: 'download',
      percent: progressPercent('download', downloaded, missing.length),
      current: downloaded,
      total: missing.length,
      label: `正在补全游戏文件 ${downloaded}/${missing.length}`,
      detail: entry.label,
    });
  });
  return { checked, missing: missing.length, downloaded };
}

/** Check and download everything needed by a version. */
export async function checkGameFiles(versionId: string, options: FileCheckOptions = {}): Promise<FileCheckResult> {
  const resolved = resolveVersion(versionId);
  if (!resolved) throw new Error(`版本 ${versionId} 未安装或版本文件缺失`);
  const full = Boolean(options.full);
  const json = resolved.json;
  const entries: FileEntry[] = [];

  const client = clientEntry(versionId, json);
  if (client) entries.push(client);
  else if (!fs.existsSync(versionJarPath(versionId))) {
    throw new Error(`版本 ${versionId} 缺少客户端 jar，且版本 JSON 没有下载地址`);
  }
  entries.push(...libraryEntries(json));
  const logging = loggingEntry(json);
  if (logging) entries.push(logging);

  const index = await ensureAssetIndex(json, full, options);
  if (index) entries.push(...assetEntries(index, full));

  report(options, {
    phase: 'check',
    percent: 8,
    current: 0,
    total: entries.length,
    label: '正在检查游戏文件',
  });
  const result = await repairEntries(entries, options);
  return { mode: full ? 'full' : 'quick', ...result };
}

/**
 * Start a manual repair as a background task.  A second click while the same
 * version is running returns the existing task instead of starting a second
 * download storm.
 */
const runningRepairs = new Map<string, string>();

export function startGameFileRepair(versionId: string, full = true): { taskId: string } {
  const existing = runningRepairs.get(versionId);
  if (existing) return { taskId: existing };
  if (!resolveVersion(versionId)) throw new Error(`版本 ${versionId} 未安装或版本文件缺失`);

  const task = createTask('repair', `${versionId} 文件补全`);
  runningRepairs.set(versionId, task.id);
  task.update({ current: 0, total: 0, label: full ? '正在检查全部文件…' : '正在检查缺失文件…' });
  task.log(`开始补全 ${versionId}（${full ? '完整校验' : '快速检查'}）`);

  void runRepairTask(task, versionId, full).finally(() => {
    if (runningRepairs.get(versionId) === task.id) runningRepairs.delete(versionId);
  });
  return { taskId: task.id };
}

async function runRepairTask(task: Task, versionId: string, full: boolean) {
  let lastPhase = '';
  try {
    const result = await checkGameFiles(versionId, {
      full,
      shouldCancel: () => task.cancelled,
      onProgress: (progress) => {
        task.update({
          current: progress.current,
          total: progress.total,
          label: progress.label,
          detail: progress.detail,
        });
        if (progress.phase !== lastPhase) {
          lastPhase = progress.phase;
          task.log(progress.label);
        }
      },
    });
    task.update({ current: result.checked, total: result.checked, label: '文件检查完成' });
    task.log(`检查 ${result.checked} 个文件，补全 ${result.downloaded} 个`);
    task.done(result);
  } catch (err) {
    if (err instanceof TaskCancelledError) {
      if (task.info.state === 'running') task.cancel();
      return;
    }
    if (task.info.state === 'running') task.fail(err);
  }
}
