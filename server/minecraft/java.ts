import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { JavaInfo } from '../../shared/types.js';
import { getSettings } from '../config.js';

const VERSION_RE = /version "([^"]+)"/i;

export function parseJavaVersion(output: string): { version: string; major: number } | null {
  const m = VERSION_RE.exec(output);
  if (!m) return null;
  const version = m[1];
  const parts = version.split(/[._+-]/).map((p) => Number.parseInt(p, 10));
  let major = parts[0] || 0;
  if (major === 1 && parts.length > 1) major = parts[1] || 0;
  return { version, major };
}

export function probeJava(javaPath: string): JavaInfo | null {
  try {
    if (!fs.existsSync(javaPath)) return null;
    const res = spawnSync(javaPath, ['-version'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const output = `${res.stdout || ''}\n${res.stderr || ''}`;
    const parsed = parseJavaVersion(output);
    if (!parsed) return null;
    const vendor = /(Temurin|Adoptium)/i.test(output)
      ? 'Eclipse Temurin'
      : /(Microsoft)/i.test(output)
        ? 'Microsoft'
        : /(Zulu)/i.test(output)
          ? 'Azul Zulu'
          : /(GraalVM)/i.test(output)
            ? 'GraalVM'
            : /(Oracle)/i.test(output)
              ? 'Oracle'
              : /(OpenJDK)/i.test(output)
                ? 'OpenJDK'
                : 'Java';
    const arch = /64-Bit/i.test(output) ? 'x64' : /32-Bit/i.test(output) ? 'x86' : process.arch;
    return { path: javaPath, version: parsed.version, major: parsed.major, vendor, arch };
  } catch {
    return null;
  }
}

let cachedList: { at: number; list: JavaInfo[] } | null = null;

export function listJava(force = false): JavaInfo[] {
  if (!force && cachedList && Date.now() - cachedList.at < 60_000) return cachedList.list;
  const candidates = new Set<string>();
  const settings = getSettings();
  if (settings.javaPath) candidates.add(settings.javaPath);

  const javaHome = process.env.JAVA_HOME;
  if (javaHome) candidates.add(path.join(javaHome, 'bin', 'java.exe'));

  // java on PATH
  const which = spawnSync('where', ['java'], { encoding: 'utf8', windowsHide: true });
  if (which.status === 0) {
    for (const line of (which.stdout || '').split(/\r?\n/)) {
      if (line.trim()) candidates.add(line.trim());
    }
  }

  const roots = [
    'C:\\Program Files\\Java',
    'C:\\Program Files\\Eclipse Adoptium',
    'C:\\Program Files\\Eclipse Foundation',
    'C:\\Program Files\\Microsoft',
    'C:\\Program Files\\Zulu',
    'C:\\Program Files\\BellSoft',
    'C:\\Program Files\\Amazon Corretto',
    'C:\\Program Files\\Minecraft Launcher\\runtime',
    'C:\\Program Files (x86)\\Minecraft Launcher\\runtime',
  ];
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    roots.push(path.join(localAppData, 'Programs', 'Eclipse Adoptium'));
    roots.push(path.join(localAppData, 'Programs', 'Microsoft'));
    roots.push(path.join(localAppData, 'Packages'));
    roots.push(path.join(localAppData, 'Minecraft Launcher', 'runtime'));
  }

  for (const root of roots) {
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const exe = path.join(root, entry.name, 'bin', 'java.exe');
        if (fs.existsSync(exe)) candidates.add(exe);
        // Minecraft launcher runtime layout: runtime/<component>/<platform>/bin/java.exe
        if (/runtime/i.test(root)) {
          const nested = path.join(root, entry.name, 'windows-x64', 'bin', 'java.exe');
          if (fs.existsSync(nested)) candidates.add(nested);
        }
      }
    } catch {
      /* ignore missing root */
    }
  }

  // Recursive scan of the bundled java dir (downloaded runtimes).
  const bundled = path.join(process.cwd(), 'data', 'java');
  try {
    for (const entry of fs.readdirSync(bundled, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const exe = path.join(bundled, entry.name, 'bin', 'java.exe');
      if (fs.existsSync(exe)) candidates.add(exe);
    }
  } catch {
    /* ignore */
  }

  const list: JavaInfo[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const real = path.resolve(candidate).toLowerCase();
    if (seen.has(real)) continue;
    seen.add(real);
    const info = probeJava(candidate);
    if (info) list.push(info);
  }
  list.sort((a, b) => b.major - a.major);
  cachedList = { at: Date.now(), list };
  return list;
}

/** Pick the best java for the required major version. */
export function pickJava(requiredMajor: number): JavaInfo {
  const settings = getSettings();
  if (settings.javaPath) {
    const own = probeJava(settings.javaPath);
    if (own) return own;
  }
  const list = listJava();
  if (!list.length) {
    throw new Error('没有找到 Java。请先安装 Java 21 或在设置里手动指定 Java 路径。');
  }
  const ok = list.filter((j) => j.major >= requiredMajor).sort((a, b) => a.major - b.major);
  if (ok.length) return ok[0];
  return list.sort((a, b) => b.major - a.major)[0];
}

export function clearJavaCache() {
  cachedList = null;
}
