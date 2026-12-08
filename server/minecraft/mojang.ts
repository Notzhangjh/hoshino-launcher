/**
 * Mojang version manifest / version json access with a 5 minute memory cache
 * and BMCLAPI fallback (official first unless the user chose bmclapi).
 */
import type { RemoteVersion, VersionManifest } from '../../shared/types.js';
import { bmclapiUrl, fetchJson, fetchText } from '../http.js';
import { getSettings } from '../config.js';
import type { VersionJson } from './versionJson.js';

export const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const MANIFEST_MIRROR = 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json';
const MANIFEST_TTL = 5 * 60 * 1000;
const VERSION_JSON_TTL = 30 * 60 * 1000;

interface ManifestCache {
  at: number;
  data: VersionManifest;
}

let manifestCache: ManifestCache | null = null;
const versionJsonCache = new Map<string, { at: number; data: VersionJson }>();

export interface AssetIndexEntry {
  hash: string;
  size: number;
}

export interface AssetIndex {
  objects: Record<string, AssetIndexEntry>;
  map_to_resources?: boolean;
  virtual?: boolean;
}

function orderedUrls(official: string, mirror?: string | null): string[] {
  const urls: string[] = [];
  const isMirrorMode = getSettings().downloadSource === 'bmclapi';
  if (isMirrorMode && mirror) urls.push(mirror);
  urls.push(official);
  if (!isMirrorMode && mirror && mirror !== official) urls.push(mirror);
  return urls;
}

/** Fetch JSON trying the official host and the BMCLAPI mirror (order by settings). */
export async function fetchJsonAuto<T>(official: string, mirror?: string | null, timeoutMs = 30_000): Promise<T> {
  let lastErr: unknown;
  for (const url of orderedUrls(official, mirror ?? bmclapiUrl(official))) {
    try {
      return await fetchJson<T>(url, { timeoutMs });
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Fetch text (e.g. maven-metadata.xml) with the same mirror strategy. */
export async function fetchTextAuto(official: string, mirror?: string | null, timeoutMs = 30_000): Promise<string> {
  let lastErr: unknown;
  for (const url of orderedUrls(official, mirror ?? bmclapiUrl(official))) {
    try {
      return await fetchText(url, { timeoutMs });
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function getManifest(force = false): Promise<VersionManifest> {
  if (!force && manifestCache && Date.now() - manifestCache.at < MANIFEST_TTL) return manifestCache.data;
  const raw = await fetchJsonAuto<VersionManifest>(MANIFEST_URL, MANIFEST_MIRROR, 30_000);
  if (!raw || !Array.isArray(raw.versions)) throw new Error('版本清单格式异常（缺少 versions）');
  const data: VersionManifest = { latest: raw.latest, versions: raw.versions };
  manifestCache = { at: Date.now(), data };
  return data;
}

/** Remote version list (already unwrapped, as the frontend expects). */
export async function getRemoteVersions(force = false): Promise<RemoteVersion[]> {
  const manifest = await getManifest(force);
  return manifest.versions.map((v) => ({
    id: v.id,
    type: v.type,
    url: v.url,
    time: v.time,
    releaseTime: v.releaseTime,
    sha1: v.sha1,
  }));
}

export async function getVersionEntry(id: string): Promise<RemoteVersion | null> {
  const manifest = await getManifest();
  return manifest.versions.find((v) => v.id === id) ?? null;
}

export async function getVersionJsonByUrl(url: string, force = false): Promise<VersionJson> {
  const hit = versionJsonCache.get(url);
  if (!force && hit && Date.now() - hit.at < VERSION_JSON_TTL) return hit.data;
  const data = await fetchJsonAuto<VersionJson>(url, bmclapiUrl(url) ?? undefined, 45_000);
  if (!data || typeof data.id !== 'string') throw new Error('版本 JSON 格式异常');
  versionJsonCache.set(url, { at: Date.now(), data });
  return data;
}

export async function getVersionJsonById(id: string): Promise<VersionJson> {
  const entry = await getVersionEntry(id);
  if (!entry) throw new Error(`未找到 Minecraft 版本 ${id}`);
  return getVersionJsonByUrl(entry.url);
}

export async function getAssetIndex(json: VersionJson): Promise<AssetIndex> {
  const info = json.assetIndex;
  if (!info?.url) throw new Error('该版本缺少资源索引地址');
  const index = await fetchJsonAuto<AssetIndex>(info.url, bmclapiUrl(info.url) ?? undefined, 60_000);
  if (!index || typeof index.objects !== 'object' || !index.objects) throw new Error('资源索引格式异常');
  return index;
}

export function clearManifestCache() {
  manifestCache = null;
  versionJsonCache.clear();
}
