/**
 * Local version scanning / inheritance resolution / detail extraction.
 * One broken version must never break the whole list, so every directory is
 * processed inside its own try/catch and reported as broken=true instead.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LoaderType, LocalVersion, VersionDetail } from '../../shared/types.js';
import { DATA_DIR, gamePaths, versionDir, versionJsonPath } from '../config.js';
import type { VersionJson } from './versionJson.js';
import { classpathLibraries, mergeVersionJson, resolveLibraries } from './versionJson.js';

const META_FILE = path.join(DATA_DIR, 'version-meta.json');

interface VersionMetaEntry {
  lastPlayed?: string;
}

type VersionMetaMap = Record<string, VersionMetaEntry>;

function readMetaMap(): VersionMetaMap {
  try {
    const raw = JSON.parse(fs.readFileSync(META_FILE, 'utf8')) as VersionMetaMap;
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function writeMetaMap(map: VersionMetaMap) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(META_FILE, JSON.stringify(map, null, 2), 'utf8');
  } catch {
    /* metadata is best effort */
  }
}

export function markPlayed(id: string) {
  const map = readMetaMap();
  map[id] = { ...map[id], lastPlayed: new Date().toISOString() };
  writeMetaMap(map);
}

export function getLastPlayed(id: string): string | undefined {
  return readMetaMap()[id]?.lastPlayed;
}

export function isSafeVersionId(id: string): boolean {
  if (!id || id.length > 128) return false;
  if (id === '.' || id === '..') return false;
  if (/[\\/]/.test(id) || id.includes('..')) return false;
  if (/[\u0000-\u001f<>:"|?*]/.test(id)) return false;
  return true;
}

/** Read a version json; falls back to any single json file inside the folder. */
export function readRawVersionJson(id: string): VersionJson | null {
  if (!isSafeVersionId(id)) return null;
  const dir = versionDir(id);
  const preferred = versionJsonPath(id);
  let file = preferred;
  if (!fs.existsSync(file)) {
    try {
      const candidates = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.json'))
        .map((e) => path.join(dir, e.name));
      if (!candidates.length) return null;
      file = candidates[0];
    } catch {
      return null;
    }
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as VersionJson;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export interface ResolvedVersion {
  id: string;
  json: VersionJson;
  /** Child id followed by inherited parent ids. */
  chain: string[];
  missingParent?: string;
}

/**
 * Merge a version with its parents. The written install json is self-contained,
 * so a missing parent is tolerated (the child data is used as-is).
 */
export function resolveVersion(id: string): ResolvedVersion | null {
  const raw = readRawVersionJson(id);
  if (!raw) return null;
  const chain = [id];
  const seen = new Set([id]);
  let merged = raw;
  let missingParent: string | undefined;
  let inherited = raw.inheritsFrom;
  while (inherited) {
    if (seen.has(inherited)) break;
    seen.add(inherited);
    const parent = readRawVersionJson(inherited);
    if (!parent) {
      missingParent = inherited;
      break;
    }
    merged = mergeVersionJson(merged, parent, id);
    chain.push(inherited);
    inherited = parent.inheritsFrom;
  }
  return { id, json: merged, chain, missingParent };
}

function detectGameVersion(id: string, raw: VersionJson, chain: string[], missingParent?: string): string {
  const meta = raw._hoshino ?? raw._moonlight;
  if (meta?.gameVersion) return meta.gameVersion;
  if (raw.inheritsFrom) return raw.inheritsFrom;
  const root = chain[chain.length - 1];
  if (root && root !== id) return root;
  const idMatch = /^(\d+\.\d+(?:\.\d+)?)(?:$|[-_ ].*)/.exec(id);
  if (idMatch) return idMatch[1];
  return missingParent ?? raw.id ?? id;
}

function detectLoader(id: string, json: VersionJson): { loader: LoaderType; loaderVersion?: string } {
  const meta = json._hoshino ?? json._moonlight;
  if (meta?.loader && ['vanilla', 'fabric', 'quilt', 'forge', 'neoforge'].includes(meta.loader)) {
    return { loader: meta.loader as LoaderType, loaderVersion: meta.loaderVersion };
  }

  const libraryNames = (json.libraries ?? []).map((l) => String(l.name ?? '')).join(' ');
  const haystack = `${id} ${json.mainClass ?? ''} ${libraryNames}`.toLowerCase();
  let loader: LoaderType = 'vanilla';
  if (haystack.includes('fabric')) loader = 'fabric';
  else if (haystack.includes('quilt')) loader = 'quilt';
  else if (haystack.includes('neoforge') || haystack.includes('net.neoforged')) loader = 'neoforge';
  else if (haystack.includes('forge') || haystack.includes('cpw.mods')) loader = 'forge';
  if (loader === 'vanilla') return { loader };

  const findLibVersion = (regex: RegExp): string | undefined => {
    for (const lib of json.libraries ?? []) {
      const match = regex.exec(String(lib.name ?? ''));
      if (match) return match[1];
    }
    return undefined;
  };

  let loaderVersion: string | undefined;
  switch (loader) {
    case 'fabric':
      loaderVersion = findLibVersion(/^net\.fabricmc:fabric-loader:([^:@]+)/i);
      break;
    case 'quilt':
      loaderVersion = findLibVersion(/^org\.quiltmc:quilt-loader:([^:@]+)/i);
      break;
    case 'neoforge':
      loaderVersion = findLibVersion(/^net\.neoforged:neoforge:([^:@]+)/i);
      if (!loaderVersion) {
        const forgeLib = findLibVersion(/^net\.neoforged:forge:([^:@]+)/i);
        if (forgeLib) loaderVersion = forgeLib.replace(/^\d+\.\d+(?:\.\d+)?-/, '');
      }
      break;
    case 'forge': {
      const lib = findLibVersion(/^net\.minecraftforge:forge:([^:@]+)/i);
      loaderVersion = lib ? lib.replace(/^\d+\.\d+(?:\.\d+)?-/, '') : undefined;
      break;
    }
  }
  if (!loaderVersion) {
    const idMatch = /(?:^|[-_])(?:fabric|quilt|forge|neoforge)[-_]?(\d[\w.+-]*)/i.exec(id);
    if (idMatch) loaderVersion = idMatch[1];
  }
  return { loader, loaderVersion };
}

function countEntries(dir: string, mode: 'mods' | 'packs'): number {
  let count = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) {
        if (mode === 'packs' && fs.existsSync(path.join(dir, entry.name, 'pack.mcmeta'))) count++;
        else if (mode === 'packs') count++;
        continue;
      }
      if (!entry.isFile()) continue;
      const name = entry.name.toLowerCase();
      if (mode === 'mods') {
        if (name.endsWith('.jar') || name.endsWith('.jar.disabled')) count++;
      } else if (name.endsWith('.zip')) {
        count++;
      }
    }
  } catch {
    /* missing folder -> 0 */
  }
  return count;
}

export function scanLocalVersions(): LocalVersion[] {
  const dir = gamePaths().versionsDir;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const meta = readMetaMap();
  const result: LocalVersion[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const id = entry.name;
    const vdir = versionDir(id);
    if (!isSafeVersionId(id)) continue;
    try {
      const raw = readRawVersionJson(id);
      if (!raw) {
        result.push({
          id,
          gameVersion: id,
          type: 'unknown',
          loader: 'vanilla',
          path: vdir,
          modCount: 0,
          resourcePackCount: 0,
          shaderPackCount: 0,
          broken: true,
        });
        continue;
      }
      const resolved = resolveVersion(id);
      const json = resolved?.json ?? raw;
      const chain = resolved?.chain ?? [id];
      const gameVersion = detectGameVersion(id, raw, chain, resolved?.missingParent);
      const { loader, loaderVersion } = detectLoader(id, json);
      result.push({
        id,
        gameVersion,
        type: String(raw.type ?? json.type ?? 'release'),
        loader,
        loaderVersion,
        path: vdir,
        modCount: countEntries(path.join(vdir, 'mods'), 'mods'),
        resourcePackCount: countEntries(path.join(vdir, 'resourcepacks'), 'packs'),
        shaderPackCount: countEntries(path.join(vdir, 'shaderpacks'), 'packs'),
        lastPlayed: meta[id]?.lastPlayed,
        broken: !json.mainClass ? true : undefined,
      });
    } catch {
      result.push({
        id,
        gameVersion: id,
        type: 'unknown',
        loader: 'vanilla',
        path: vdir,
        modCount: 0,
        resourcePackCount: 0,
        shaderPackCount: 0,
        broken: true,
      });
    }
  }
  result.sort((a, b) => {
    const at = a.lastPlayed ? Date.parse(a.lastPlayed) : 0;
    const bt = b.lastPlayed ? Date.parse(b.lastPlayed) : 0;
    if (at !== bt) return bt - at;
    return b.id.localeCompare(a.id);
  });
  return result;
}

function directorySize(dir: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    try {
      if (entry.isDirectory()) total += directorySize(full);
      else if (entry.isFile()) total += fs.statSync(full).size;
    } catch {
      /* skip unreadable entry */
    }
  }
  return total;
}

export function getVersionDetail(id: string): VersionDetail | null {
  if (!isSafeVersionId(id)) return null;
  const raw = readRawVersionJson(id);
  if (!raw) return null;
  const resolved = resolveVersion(id);
  const json = resolved?.json ?? raw;
  const chain = resolved?.chain ?? [id];
  const gameVersion = detectGameVersion(id, raw, chain, resolved?.missingParent);
  const { loader, loaderVersion } = detectLoader(id, json);
  const vdir = versionDir(id);
  const libraries = classpathLibraries(resolveLibraries(json, gamePaths().librariesDir)).length;
  return {
    id,
    type: String(raw.type ?? json.type ?? 'release'),
    releaseTime: String(json.releaseTime ?? raw.releaseTime ?? ''),
    javaMajor: Number(json.javaVersion?.majorVersion ?? 0),
    mainClass: String(json.mainClass ?? ''),
    assetIndex: String(json.assetIndex?.id ?? json.assets ?? ''),
    libraries,
    mods: countEntries(path.join(vdir, 'mods'), 'mods'),
    resourcePacks: countEntries(path.join(vdir, 'resourcepacks'), 'packs'),
    shaderPacks: countEntries(path.join(vdir, 'shaderpacks'), 'packs'),
    loader,
    loaderVersion,
    gameVersion,
    sizeBytes: directorySize(vdir),
  };
}

export function deleteLocalVersion(id: string): boolean {
  if (!isSafeVersionId(id)) throw new Error('版本 id 非法');
  const vdir = versionDir(id);
  const resolved = path.resolve(vdir);
  const root = path.resolve(gamePaths().versionsDir);
  if (!resolved.startsWith(root + path.sep)) throw new Error('版本路径越界');
  if (!fs.existsSync(resolved)) return false;
  fs.rmSync(resolved, { recursive: true, force: true });
  const map = readMetaMap();
  if (map[id]) {
    delete map[id];
    writeMetaMap(map);
  }
  return true;
}
