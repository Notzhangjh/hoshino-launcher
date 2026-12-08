/**
 * Launcher self-update: check a GitHub release or a small JSON manifest,
 * then download the installer into data/updates and optionally launch it.
 *
 * Settings.updateFeed accepts:
 *   - "owner/repo" or "https://github.com/owner/repo"
 *   - an HTTPS URL returning { version, url | downloadUrl, notes?, publishedAt? }
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import type { UpdateInfo } from '../shared/types.js';
import { DATA_DIR, ensureDir } from './config.js';
import { createTask } from './events.js';
import { downloadFile } from './http.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

export function currentVersion(): string {
  if (process.env.HOSHINO_VERSION) return process.env.HOSHINO_VERSION.trim();
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as { version?: string };
    return String(pkg.version || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

function parseVersion(input: string): number[] {
  return String(input)
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => Number.parseInt(part, 10))
    .map((n) => (Number.isFinite(n) ? n : 0));
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function githubRepo(feed: string): string | null {
  const trimmed = feed.trim().replace(/\/+$/, '');
  const short = /^([\w.-]+)\/([\w.-]+)$/.exec(trimmed);
  if (short) return `${short[1]}/${short[2]}`;
  const url = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:\/.*)?$/i.exec(trimmed);
  if (url) return `${url[1]}/${url[2]}`;
  return null;
}

async function fetchJson(url: string): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json, application/json',
        'User-Agent': 'HoshinoLauncher',
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`更新接口返回 HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new Error('检查更新超时，请稍后重试');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function pickAsset(assets: unknown): { url?: string; name?: string } {
  if (!Array.isArray(assets)) return {};
  const list = assets as { name?: string; browser_download_url?: string; size?: number }[];
  const preferred = list.find((a) => /\.(exe|msi)$/i.test(a.name || '') && a.browser_download_url);
  const fallback = list.find((a) => /\.(zip|7z)$/i.test(a.name || '') && a.browser_download_url);
  const asset = preferred || fallback || list.find((a) => a.browser_download_url);
  return asset ? { url: asset.browser_download_url, name: asset.name } : {};
}

export async function checkForUpdate(feed: string): Promise<UpdateInfo> {
  const current = currentVersion();
  const trimmed = String(feed || '').trim();
  if (!trimmed) return { configured: false, currentVersion: current, hasUpdate: false };

  const repo = githubRepo(trimmed);
  if (repo) {
    const data = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`);
    const latest = String(data.tag_name || data.name || '').replace(/^v/i, '');
    if (!latest) throw new Error('这个 GitHub 仓库还没有发布版本');
    const asset = pickAsset(data.assets);
    return {
      configured: true,
      currentVersion: current,
      latestVersion: latest,
      hasUpdate: compareVersions(latest, current) > 0,
      url: asset.url || String(data.html_url || ''),
      assetName: asset.name,
      notes: typeof data.body === 'string' ? data.body.slice(0, 4000) : '',
      publishedAt: String(data.published_at || ''),
    };
  }

  if (!/^https:\/\//i.test(trimmed)) throw new Error('更新源必须是 GitHub 仓库或 HTTPS 地址');
  const data = await fetchJson(trimmed);
  const latest = String(data.latestVersion || data.version || '').replace(/^v/i, '');
  if (!latest) throw new Error('更新清单里缺少 version 字段');
  const url = String(data.url || data.downloadUrl || data.html_url || '');
  return {
    configured: true,
    currentVersion: current,
    latestVersion: latest,
    hasUpdate: compareVersions(latest, current) > 0,
    url: url || undefined,
    assetName: inferAssetName(url) || (typeof data.assetName === 'string' ? data.assetName : undefined),
    notes: typeof data.notes === 'string' ? data.notes : typeof data.body === 'string' ? data.body : '',
    publishedAt: String(data.publishedAt || data.published_at || ''),
  };
}

function inferAssetName(url: string): string | undefined {
  try {
    const base = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    return /\.(exe|msi|zip|7z)$/i.test(base) ? base : undefined;
  } catch {
    return undefined;
  }
}

export function updatesDir(): string {
  return ensureDir(path.join(DATA_DIR, 'updates'));
}

/** Start a background download of an update asset. */
export function startUpdateDownload(url: string, rawName: string): { taskId: string } {
  if (!/^https:\/\//i.test(url)) throw new Error('更新下载地址必须是 HTTPS');
  const name = path.basename(String(rawName || '').replace(/\\/g, '/')).replace(/[\\/:*?"<>|]/g, '_');
  if (!name || name === '.' || name === '..') throw new Error('更新文件名不合法');
  const dest = path.join(updatesDir(), name);
  const task = createTask('update', `下载启动器更新 ${name}`);
  void (async () => {
    try {
      task.update({ current: 0, total: 1, label: '连接更新服务器…' });
      try {
        const head = await fetch(url, { method: 'HEAD' });
        const type = head.headers.get('content-type') || '';
        if (type.includes('text/html')) throw new Error('这个链接指向网页而不是安装包，请填写直接下载地址');
      } catch (err) {
        if (err instanceof Error && err.message.includes('网页而不是安装包')) throw err;
        /* HEAD 不被支持时继续，后面靠真实下载判断 */
      }
      await downloadFile(url, dest, {
        force: true,
        onProgress: (received, total) => {
          const percent = total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0;
          task.update({ current: received, total: Math.max(total, 1), label: `下载更新 ${percent}%` });
        },
      });
      task.log(`更新安装包已下载：${dest}`);
      task.done({ path: dest, name });
    } catch (err) {
      task.fail(err);
    }
  })();
  return { taskId: task.id };
}

/** Open a downloaded installer (or reveal it when it is not executable). */
export function installUpdate(rawPath: string): { ok: true; launched: boolean } {
  const file = path.resolve(String(rawPath || ''));
  const root = path.resolve(updatesDir());
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) {
    throw new Error('更新文件不存在或不在更新目录内');
  }
  if (/\.(exe|msi)$/i.test(file)) {
    const child = spawn(file, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return { ok: true, launched: true };
  }
  spawn('explorer.exe', ['/select,', file], { detached: true, stdio: 'ignore' }).unref();
  return { ok: true, launched: false };
}
