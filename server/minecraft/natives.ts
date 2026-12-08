/**
 * Natives extraction. Native jars are plain zips; entries are laid out as
 * `<os>/<arch>/<path>` (LWJGL 3) or flat (legacy). Every file is placed
 * directly into <version>/natives and only the current OS/arch is taken, so
 * `-Djava.library.path=natives` can find the DLL/SO by its bare name.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ensureDir } from '../config.js';

interface ZipEntry {
  entryName: string;
  isDirectory: boolean;
  getData(): Buffer;
}

interface ZipArchive {
  getEntries(): ZipEntry[];
}

const AdmZip = createRequire(import.meta.url)('adm-zip') as new (file: string) => ZipArchive;

const OS_NAME = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
const OS_ARCH = process.arch === 'x64' ? 'x64' : process.arch === 'ia32' ? 'x86' : process.arch;

export interface NativeJar {
  file: string;
  exclude?: string[];
}

function isExcluded(entryName: string, patterns: string[] | undefined): boolean {
  if (entryName.startsWith('META-INF/')) return true;
  if (/\.(sha1|git|gitignore)$/i.test(entryName)) return true;
  if (!patterns) return false;
  return patterns.some((pattern) => {
    const prefix = pattern.replace(/\\/g, '/').replace(/\*+$/, '');
    return prefix.length > 0 && entryName.startsWith(prefix);
  });
}

/**
 * Map a jar entry to the flat file name it should get inside the natives dir.
 * Returns null when the entry belongs to another OS/arch or only carries metadata.
 */
function nativeTargetName(entryName: string): string | null {
  let name = entryName.replace(/\\/g, '/');
  const scoped = /^(windows|linux|macos)\/([A-Za-z0-9_]+)\/(.+)$/.exec(name);
  if (scoped) {
    if (scoped[1] !== OS_NAME || scoped[2] !== OS_ARCH) return null;
    name = scoped[3];
  }
  const base = path.posix.basename(name);
  if (!base || base === '.' || base === '..') return null;
  return base;
}

export interface ExtractResult {
  extracted: number;
  jars: number;
}

/** Clear the natives dir and extract every native jar into it (flattened). */
export function extractNatives(jars: NativeJar[], destDir: string, onProgress?: (done: number, total: number) => void): ExtractResult {
  ensureDir(destDir);
  fs.rmSync(destDir, { recursive: true, force: true });
  ensureDir(destDir);
  const root = path.resolve(destDir);
  let extracted = 0;
  let processed = 0;
  let failed = 0;

  for (const jar of jars) {
    processed++;
    try {
      const zip = new AdmZip(jar.file);
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const name = entry.entryName.replace(/\\/g, '/');
        if (!name || isExcluded(name, jar.exclude)) continue;
        const flatName = nativeTargetName(name);
        if (!flatName) continue;
        const target = path.resolve(root, flatName);
        if (!target.startsWith(root + path.sep)) continue; // zip-slip guard
        fs.writeFileSync(target, entry.getData());
        extracted++;
      }
    } catch {
      // A single corrupt jar must not abort the whole extraction.
      failed++;
    }
    onProgress?.(processed, jars.length);
  }
  if (jars.length > 0 && extracted === 0) {
    throw new Error(`解压 natives 失败：${jars.length} 个库中没有找到适用于 ${OS_NAME}/${OS_ARCH} 的文件`);
  }
  return { extracted, jars: jars.length - failed };
}
