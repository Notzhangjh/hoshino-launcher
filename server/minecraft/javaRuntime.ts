import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { JavaInfo } from '../../shared/types.js';
import { ensureDir, gamePaths } from '../config.js';
import { downloadFile } from '../http.js';
import { clearJavaCache, JavaMissingError, pickJava, probeJava } from './java.js';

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

async function installJava(major: number): Promise<JavaInfo> {
  const paths = gamePaths();
  const target = path.join(paths.javaDir, `temurin-${major}`);
  const existing = findJavaExe(target);
  if (existing) {
    const info = probeJava(existing);
    if (info && info.major >= major) {
      clearJavaCache();
      return info;
    }
  }

  const zipPath = path.join(paths.cacheDir, `temurin-jre-${major}.zip`);
  console.log(`[Hoshino] 正在下载 Java ${major} 运行时…`);
  await downloadFile(adoptiumUrl(major), zipPath, { force: true, timeoutMs: 600_000, retries: 2 });

  ensureDir(target);
  console.log(`[Hoshino] 正在解压 Java ${major} 运行时…`);
  new AdmZip(zipPath).extractAllTo(target, true);

  const exe = findJavaExe(target);
  if (!exe) throw new Error(`Java ${major} 运行时解压后没有找到 java.exe`);
  const info = probeJava(exe);
  if (!info) throw new Error(`Java ${major} 运行时无法执行`);
  clearJavaCache();
  console.log(`[Hoshino] Java ${major} 已就绪：${info.path}`);
  return info;
}

/**
 * Return a Java runtime that satisfies `requiredMajor`.
 * Downloads an Adoptium JRE into the launcher data dir when none is installed.
 */
export function ensureJava(requiredMajor: number): Promise<JavaInfo> {
  const major = Math.max(8, Math.trunc(requiredMajor) || 8);
  try {
    return Promise.resolve(pickJava(major));
  } catch (err) {
    if (!(err instanceof JavaMissingError)) return Promise.reject(err);
  }
  const running = inflight.get(major);
  if (running) return running;
  const job = installJava(major).finally(() => inflight.delete(major));
  inflight.set(major, job);
  return job;
}
