/**
 * Local instance content: scanning mods / resource packs / shader packs, reading
 * their embedded metadata, and the metadata manifest written by the installer.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { ContentSource, InstanceContent, LocalContentEntry } from '../../shared/types.js';
import { versionDir } from '../config.js';
import { sha1File } from '../http.js';

interface ZipEntry {
  entryName: string;
  isDirectory: boolean;
  getData(): Buffer;
}

interface ZipArchive {
  getEntries(): ZipEntry[];
  getEntry(name: string): ZipEntry | null;
}

const AdmZip = createRequire(import.meta.url)('adm-zip') as new (file: string) => ZipArchive;

export const CONTENT_DIRS = [
  { key: 'mods', dir: 'mods' },
  { key: 'resourcePacks', dir: 'resourcepacks' },
  { key: 'shaderPacks', dir: 'shaderpacks' },
] as const;

type ContentDirKey = (typeof CONTENT_DIRS)[number]['key'];

export interface InstalledFileMeta {
  source?: ContentSource;
  projectId?: string;
  title?: string;
  version?: string;
  modrinthId?: string;
  iconUrl?: string;
  sha1?: string;
}

export type ContentManifest = Record<string, InstalledFileMeta>;

const MANIFEST_DIR = '.moonlight';
const MANIFEST_FILE = 'content-manifest.json';

export function manifestPath(instanceId: string): string {
  return path.join(versionDir(instanceId), MANIFEST_DIR, MANIFEST_FILE);
}

export function readManifest(instanceId: string): ContentManifest {
  try {
    const raw = fs.readFileSync(manifestPath(instanceId), 'utf8');
    const parsed = JSON.parse(raw) as ContentManifest;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeManifest(instanceId: string, manifest: ContentManifest): void {
  const file = manifestPath(instanceId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2), 'utf8');
}

export function recordInstalled(instanceId: string, relPath: string, meta: InstalledFileMeta): void {
  const manifest = readManifest(instanceId);
  const key = relPath.replace(/\\/g, '/');
  manifest[key] = { ...manifest[key], ...meta };
  writeManifest(instanceId, manifest);
}

export function removeInstalled(instanceId: string, relPath: string): void {
  const manifest = readManifest(instanceId);
  const key = relPath.replace(/\\/g, '/');
  if (key in manifest) {
    delete manifest[key];
    writeManifest(instanceId, manifest);
  }
}

export function renameInstalled(instanceId: string, fromRel: string, toRel: string): void {
  const manifest = readManifest(instanceId);
  const from = fromRel.replace(/\\/g, '/');
  const to = toRel.replace(/\\/g, '/');
  if (from in manifest) {
    manifest[to] = manifest[from];
    delete manifest[from];
    writeManifest(instanceId, manifest);
  }
}

function stableBaseName(fileName: string): string {
  return fileName.endsWith('.disabled') ? fileName.slice(0, -'.disabled'.length) : fileName;
}

function baseTitle(fileName: string): string {
  return stableBaseName(fileName).replace(/\.(jar|zip|mrpack)$/i, '');
}

function mimeFor(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    default:
      return 'image/png';
  }
}

function iconDataUri(data: Buffer, entryName: string): string | undefined {
  if (!data.length || data.length > 512 * 1024) return undefined;
  return `data:${mimeFor(path.extname(entryName))};base64,${data.toString('base64')}`;
}

function readEntry(zip: ZipArchive, name: string): Buffer | null {
  const entry = zip.getEntry(name);
  if (!entry || entry.isDirectory) return null;
  try {
    return entry.getData();
  } catch {
    return null;
  }
}

function pickFabricIcon(icon: unknown): string | undefined {
  if (typeof icon === 'string') return icon;
  if (icon && typeof icon === 'object') {
    const map = icon as Record<string, string>;
    return map['128'] ?? map['64'] ?? map['32'] ?? Object.values(map)[0];
  }
  return undefined;
}

interface JarInfo {
  title?: string;
  version?: string;
  iconUrl?: string;
  projectId?: string;
  modrinthId?: string;
}

function parseFabricMeta(text: string): JarInfo | null {
  try {
    const meta = JSON.parse(text) as {
      id?: string;
      name?: string;
      version?: string;
      icon?: unknown;
    };
    return {
      title: meta.name || meta.id,
      version: meta.version,
      projectId: meta.id,
      modrinthId: meta.id,
    };
  } catch {
    return null;
  }
}

/** Minimal TOML reader for the first [[mods]] block in mods.toml. */
function parseModsToml(text: string): JarInfo | null {
  const lines = text.split(/\r?\n/);
  let inMods = false;
  let done = false;
  const info: JarInfo = {};
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/^\[\[mods\]\]/.test(line)) {
      if (inMods) {
        done = true;
        break;
      }
      inMods = true;
      continue;
    }
    if (!inMods) continue;
    if (line.startsWith('[')) break;
    const m = /^(\w+)\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(line);
    if (!m) continue;
    const value = m[2].replace(/\\(["\\])/g, '$1');
    if (m[1] === 'modId') info.projectId = value;
    else if (m[1] === 'displayName') info.title = value;
    else if (m[1] === 'version') info.version = value;
    else if (m[1] === 'logoFile') info.iconUrl = `entry:${value}`;
  }
  if (!inMods || !done) {
    // A single [[mods]] block still yields usable values.
  }
  return info.title || info.projectId ? info : null;
}

function parseLegacyModsJson(text: string): JarInfo | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    const list = Array.isArray(parsed) ? parsed : (parsed as { modList?: unknown[] })?.modList;
    const first = Array.isArray(list) ? (list[0] as Record<string, unknown>) : undefined;
    if (!first) return null;
    return {
      title: typeof first.name === 'string' ? first.name : undefined,
      version: typeof first.version === 'string' ? first.version : undefined,
      projectId: typeof first.modid === 'string' ? first.modid : undefined,
      iconUrl: typeof first.logoFile === 'string' ? `entry:${first.logoFile}` : undefined,
    };
  } catch {
    return null;
  }
}

function readJarInfo(file: string): JarInfo {
  let zip: ZipArchive;
  try {
    zip = new AdmZip(file);
  } catch {
    return {};
  }

  const fabricText = readEntry(zip, 'fabric.mod.json');
  if (fabricText) {
    const info = parseFabricMeta(fabricText.toString('utf8'));
    if (info) {
      try {
        const meta = JSON.parse(fabricText.toString('utf8')) as { icon?: unknown };
        const iconPath = pickFabricIcon(meta.icon);
        if (iconPath) {
          const data = readEntry(zip, iconPath);
          if (data) info.iconUrl = iconDataUri(data, iconPath);
        }
      } catch {
        /* ignore */
      }
      return info;
    }
  }

  const toml = readEntry(zip, 'META-INF/mods.toml') ?? readEntry(zip, 'META-INF/neoforge.mods.toml');
  if (toml) {
    const info = parseModsToml(toml.toString('utf8'));
    if (info) {
      if (info.iconUrl?.startsWith('entry:')) {
        const iconPath = info.iconUrl.slice('entry:'.length);
        const data = readEntry(zip, iconPath);
        info.iconUrl = data ? iconDataUri(data, iconPath) : undefined;
      }
      return info;
    }
  }

  const legacy = readEntry(zip, 'mcmod.info');
  if (legacy) {
    const info = parseLegacyModsJson(legacy.toString('utf8'));
    if (info) {
      if (info.iconUrl?.startsWith('entry:')) {
        const iconPath = info.iconUrl.slice('entry:'.length);
        const data = readEntry(zip, iconPath);
        info.iconUrl = data ? iconDataUri(data, iconPath) : undefined;
      }
      return info;
    }
  }

  return {};
}

function packDescription(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const obj = value as { text?: string; extra?: unknown[] };
    const parts = [obj.text ?? ''];
    for (const extra of obj.extra ?? []) parts.push(packDescription(extra));
    return parts.join('');
  }
  return '';
}

function readPackInfo(file: string): JarInfo {
  let zip: ZipArchive;
  try {
    zip = new AdmZip(file);
  } catch {
    return {};
  }
  const meta = readEntry(zip, 'pack.mcmeta');
  if (!meta) return {};
  try {
    const parsed = JSON.parse(meta.toString('utf8')) as {
      pack?: { pack_format?: number; description?: unknown };
    };
    const description = packDescription(parsed.pack?.description)
      .replace(/§[0-9a-fk-or]/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      title: description ? description.slice(0, 100) : undefined,
      version: parsed.pack?.pack_format !== undefined ? `格式 ${parsed.pack.pack_format}` : undefined,
    };
  } catch {
    return {};
  }
}

async function scanDir(
  instanceRoot: string,
  sub: string,
  kind: 'mod' | 'resourcepack' | 'shader',
  manifest: ContentManifest,
): Promise<LocalContentEntry[]> {
  const dir = path.join(instanceRoot, sub);
  let names: string[];
  try {
    names = await fsp.readdir(dir);
  } catch {
    return [];
  }

  const entries: LocalContentEntry[] = [];
  for (const fileName of names) {
    if (fileName.startsWith('.')) continue;
    const enabled = !fileName.endsWith('.disabled');
    const full = path.join(dir, fileName);
    let stat: fs.Stats;
    try {
      stat = await fsp.stat(full);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    if (!/\.(jar|zip|mrpack)(\.disabled)?$/i.test(fileName)) continue;

    const rel = `${sub}/${stableBaseName(fileName)}`;
    const meta = manifest[rel] ?? {};
    let info: JarInfo = {};
    if (kind === 'mod') info = readJarInfo(full);
    else if (kind === 'resourcepack') info = readPackInfo(full);
    else info = {};

    const sha1 = meta.sha1 ?? (await sha1File(full).catch(() => undefined));

    entries.push({
      fileName,
      enabled,
      size: stat.size,
      sha1,
      title: meta.title || info.title || baseTitle(fileName),
      iconUrl: meta.iconUrl || info.iconUrl,
      projectId: meta.projectId || info.projectId,
      source: meta.source,
      version: meta.version || info.version,
      modrinthId: meta.modrinthId,
    });
  }

  // Newest files first reads better in the UI.
  entries.sort((a, b) => a.title!.localeCompare(b.title!, 'zh-CN'));
  return entries;
}

export async function scanInstanceContent(instanceId: string): Promise<InstanceContent> {
  const root = versionDir(instanceId);
  const manifest = readManifest(instanceId);
  return {
    mods: await scanDir(root, 'mods', 'mod', manifest),
    resourcePacks: await scanDir(root, 'resourcepacks', 'resourcepack', manifest),
    shaderPacks: await scanDir(root, 'shaderpacks', 'shader', manifest),
  };
}

const ALLOWED_SUBS: string[] = CONTENT_DIRS.map((d) => d.dir);

/** Resolve a UI-provided `file` (basename or relative path) to an existing path inside the instance. */
export async function resolveContentFile(
  instanceId: string,
  file: string,
): Promise<{ full: string; rel: string; sub: string }> {
  const root = path.resolve(versionDir(instanceId));
  const cleaned = (file ?? '').replace(/\\/g, '/').trim();
  if (!cleaned) throw new Error('缺少文件名');

  const candidates: string[] = [];
  if (cleaned.includes('/')) {
    candidates.push(cleaned);
  } else {
    for (const sub of ALLOWED_SUBS) {
      candidates.push(`${sub}/${cleaned}`, `${sub}/${cleaned}.disabled`);
    }
  }

  for (const rel of candidates) {
    const full = path.resolve(root, rel);
    if (full !== root && !full.startsWith(root + path.sep)) continue;
    const sub = rel.split('/')[0];
    if (!ALLOWED_SUBS.includes(sub)) continue;
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return { full, rel, sub };
  }
  throw new Error(`文件不存在：${file}`);
}

export async function toggleContentFile(instanceId: string, file: string): Promise<{ enabled: boolean; file: string }> {
  const { full, rel } = await resolveContentFile(instanceId, file);
  const disabled = full.endsWith('.disabled');
  const target = disabled ? full.slice(0, -'.disabled'.length) : `${full}.disabled`;
  await fsp.rename(full, target);
  const targetRel = disabled ? rel : `${rel}.disabled`;
  renameInstalled(instanceId, rel, targetRel);
  return { enabled: disabled, file: path.basename(target) };
}

export async function deleteContentFile(instanceId: string, file: string): Promise<void> {
  const { full, rel } = await resolveContentFile(instanceId, file);
  await fsp.rm(full, { force: true });
  removeInstalled(instanceId, rel);
}

export function contentScriptDirectory(instanceId: string, sub: string): string {
  const dir = (sub ?? 'mods').replace(/\\/g, '/');
  if (!ALLOWED_SUBS.includes(dir)) throw new Error(`不允许打开目录：${sub}`);
  return path.join(versionDir(instanceId), dir);
}

export type { ContentDirKey };
