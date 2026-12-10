import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { JavaInfo } from '../../shared/types.js';
import { ensureDir, gamePaths } from '../config.js';
import { downloadFile } from '../http.js';
import { clearJavaCache, JavaMissingError, pickJava, probeJava } from './java.js';

export interface JavaProgress {
  phase: 'download' | 'extract' | 'verify' | 'ready';
  /** 0-100 within the Java preparation step. */
  percent: number;
  label: string;
  received?: number;
  total?: number;
  speed?: number;
}

const inflight = new Map<number, Promise<JavaInfo>>();

function findJavaExe(root: string): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === 'java.exe') return path.join(root, entry.name);
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findJavaExe(path.join(root, entry.name));
    if (found) return found;
  }
  return null;
}

function adoptiumUrl(major: number): string {
  return `https://api.adoptium.net/v3/binary/latest/${major}/ga/windows/x64/jre/hotspot/normal/eclipse`;
}

async function installJava(major: number, onProgress?: (progress: JavaProgress) => void): Promise<JavaInfo> {
  const paths = gamePaths();
  const target = path.join(paths.javaDir, `temurin-${major}`);
  const existing = findJavaExe(target);
  if (existing) {
    const info = probeJava(existing);
    if (info && info.major >= major) {
      clearJavaCache();
      onProgress?.({ phase: 'ready', percent: 100, label: `Java ${info.major} 已就绪` });
      return info;
    }
  }

  const zipPath = path.join(paths.cacheDir, `temurin-jre-${major}.zip`);
  console.log(`[Hoshino] 正在下载 Java ${major} 运行时…`);
  onProgress?.({ phase: 'download', percent: 0, label: `正在下载 Java ${major} 运行时` });
  await downloadFile(adoptiumUrl(major), zipPath, {
    force: true,
    timeoutMs: 600_000,
    retries: 2,
    onProgress: (received, total, speed) => {
      const percent = total > 0 ? Math.min(96, (received / total) * 96) : 0;
      onProgress?.({
        phase: 'download',
        percent,
        label: `正在下载 Java ${major} 运行时`,
        received,
        total,
        speed,
      });
    },
  });

  ensureDir(target);
  console.log(`[Hoshino] 正在解压 Java ${major} 运行时…`);
  onProgress?.({ phase: 'extract', percent: 97, label: `正在解压 Java ${major} 运行时` });
  new AdmZip(zipPath).extractAllTo(target, true);

  const exe = findJavaExe(target);
  if (!exe) throw new Error(`Java ${major} 运行时解压后没有找到 java.exe`);
  onProgress?.({ phase: 'verify', percent: 99, label: `正在校验 Java ${major} 运行时` });
  const info = probeJava(exe);
  if (!info) throw new Error(`Java ${major} 运行时无法执行`);
  clearJavaCache();
  console.log(`[Hoshino] Java ${major} 已就绪：${info.path}`);
  onProgress?.({ phase: 'ready', percent: 100, label: `Java ${major} 已就绪` });
  return info;
}

/**
 * Return a Java runtime that satisfies `requiredMajor`.
 * Downloads an Adoptium JRE into the launcher data dir when none is installed.
 */
export function ensureJava(
  requiredMajor: number,
  onProgress?: (progress: JavaProgress) => void
): Promise<JavaInfo> {
  const major = Math.max(8, Math.trunc(requiredMajor) || 8);
  try {
    const info = pickJava(major);
    onProgress?.({ phase: 'ready', percent: 100, label: `Java ${info.major} 已就绪` });
    return Promise.resolve(info);
  } catch (err) {
    if (!(err instanceof JavaMissingError)) return Promise.reject(err);
  }
  const running = inflight.get(major);
  if (running) return running;
  const job = installJava(major, onProgress).finally(() => inflight.delete(major));
  inflight.set(major, job);
  return job;
}
