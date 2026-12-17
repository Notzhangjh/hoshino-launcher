import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensureDir, getSettings } from './config.js';

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 HoshinoLauncher/0.1';

const MIRROR_RULES: { from: RegExp; to: string }[] = [
  { from: /^https:\/\/piston-meta\.mojang\.com/, to: 'https://bmclapi2.bangbang93.com' },
  { from: /^https:\/\/piston-data\.mojang\.com/, to: 'https://bmclapi2.bangbang93.com' },
  { from: /^https:\/\/launcher\.mojang\.com/, to: 'https://bmclapi2.bangbang93.com' },
  { from: /^https:\/\/launchermeta\.mojang\.com/, to: 'https://bmclapi2.bangbang93.com' },
  { from: /^https:\/\/resources\.download\.minecraft\.net/, to: 'https://bmclapi2.bangbang93.com/assets' },
  { from: /^https:\/\/libraries\.minecraft\.net/, to: 'https://bmclapi2.bangbang93.com/maven' },
  { from: /^https:\/\/maven\.minecraftforge\.net/, to: 'https://bmclapi2.bangbang93.com/maven' },
];

export function mirrorUrl(url: string, source = getSettings().downloadSource): string {
  if (source === 'official') return url;
  if (source === 'bmclapi') {
    for (const rule of MIRROR_RULES) if (rule.from.test(url)) return url.replace(rule.from, rule.to);
    return url;
  }
  // auto: official first, bmclapi on failure
  return url;
}

export function bmclapiUrl(url: string): string | null {
  for (const rule of MIRROR_RULES) if (rule.from.test(url)) return url.replace(rule.from, rule.to);
  return null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface FetchOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  signal?: AbortSignal;
}

export async function fetchText(url: string, opts: FetchOptions = {}): Promise<string> {
  return (await fetchBuffer(url, opts)).toString('utf8');
}

export async function fetchJson<T>(url: string, opts: FetchOptions = {}): Promise<T> {
  const text = await fetchText(url, opts);
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new Error(`JSON 解析失败 (${url}): ${(e as Error).message}`);
  }
}

export async function fetchBuffer(url: string, opts: FetchOptions = {}): Promise<Buffer> {
  const retries = opts.retries ?? 3;
  const timeout = opts.timeoutMs ?? 30_000;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*', ...opts.headers },
        signal: opts.signal ?? AbortSignal.timeout(timeout),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} <- ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await sleep(400 * (attempt + 1));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export interface DownloadOptions {
  /** Expected sha1 (hex). If present, existing file is validated and skipped. */
  sha1?: string;
  size?: number;
  onProgress?: (received: number, total: number, speed: number) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  retries?: number;
  /** Force re-download even if the file exists and looks valid. */
  force?: boolean;
  /** Extra request headers (for example CurseForge's x-api-key on CDN downloads). */
  headers?: Record<string, string>;
}

export function sha1File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    const stream = fs.createReadStream(file);
    stream.on('data', (d) => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function looksValid(file: string, opts: DownloadOptions): Promise<boolean> {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile() || st.size === 0) return false;
    if (opts.size && st.size !== opts.size) return false;
    if (opts.sha1) {
      const actual = await sha1File(file);
      if (actual.toLowerCase() !== opts.sha1.toLowerCase()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Download a remote file to `dest`, atomically (temp file + rename).
 * Falls back to the BMCLAPI mirror when auto mode is on and the official URL fails.
 */
export async function downloadFile(url: string, dest: string, opts: DownloadOptions = {}): Promise<void> {
  if (!opts.force && (await looksValid(dest, opts))) return;
  ensureDir(path.dirname(dest));

  const candidates = [url];
  const mirrored = bmclapiUrl(url);
  const source = getSettings().downloadSource;
  if (source === 'bmclapi' && mirrored) candidates.unshift(mirrored);
  else if (source === 'auto' && mirrored && mirrored !== url) candidates.push(mirrored);

  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      await downloadOnce(candidate, dest, opts);
      if (opts.sha1) {
        const actual = await sha1File(dest);
        if (actual.toLowerCase() !== opts.sha1.toLowerCase()) {
          throw new Error(`文件校验失败: ${path.basename(dest)}`);
        }
      }
      return;
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw e;
      lastErr = e;
      await fsp.rm(dest, { force: true }).catch(() => {});
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function downloadOnce(url: string, dest: string, opts: DownloadOptions) {
  const retries = opts.retries ?? 3;
  const timeout = opts.timeoutMs ?? 60_000;
  const tmp = `${dest}.part`;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*', ...opts.headers },
        signal: opts.signal ?? AbortSignal.timeout(timeout),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} <- ${url}`);
      const total = Number(res.headers.get('content-length') || opts.size || 0);
      const body = res.body;
      if (!body) throw new Error('响应无内容');
      const out = fs.createWriteStream(tmp);
      const reader = body.getReader();
      let received = 0;
      const started = Date.now();
      let lastReport = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            received += value.byteLength;
            if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
            const now = Date.now();
            if (now - lastReport > 200) {
              lastReport = now;
              const speed = received / Math.max(0.2, (now - started) / 1000);
              opts.onProgress?.(received, total, speed);
            }
          }
        }
      } finally {
        await new Promise<void>((resolve, reject) => out.end((err?: Error) => (err ? reject(err) : resolve())));
      }
      opts.onProgress?.(received, total || received, 0);
      await fsp.rename(tmp, dest);
      return;
    } catch (e) {
      lastErr = e;
      await fsp.rm(tmp, { force: true }).catch(() => {});
      if (attempt < retries) await sleep(600 * (attempt + 1));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Simple concurrency pool; returns results in input order. */
export async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  onProgress?: (done: number, total: number) => void
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  let done = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
      done++;
      onProgress?.(done, items.length);
    }
  });
  await Promise.all(workers);
  return results;
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`;
}
