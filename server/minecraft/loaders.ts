/**
 * Mod loader discovery and profile fetching.
 *  - fabric / quilt: meta v2/v3 APIs
 *  - forge: maven metadata (+ promotions for the stable flag)
 *  - neoforge: maven metadata, mapped from the Minecraft version
 */
import type { LoaderOption, LoaderType } from '../../shared/types.js';
import { fetchJsonAuto, fetchTextAuto } from './mojang.js';
import type { VersionJson } from './versionJson.js';

export const LOADER_LABELS: Record<LoaderType, string> = {
  vanilla: '原版',
  fabric: 'Fabric',
  quilt: 'Quilt',
  forge: 'Forge',
  neoforge: 'NeoForge',
};

export function loaderLabel(type: LoaderType): string {
  return LOADER_LABELS[type] ?? type;
}

export function isLoaderType(value: unknown): value is LoaderType {
  return value === 'vanilla' || value === 'fabric' || value === 'quilt' || value === 'forge' || value === 'neoforge';
}

export interface LoaderVersionEntry {
  version: string;
  stable: boolean;
}

const loaderCache = new Map<string, { at: number; data: LoaderVersionEntry[] }>();
const LOADER_TTL = 5 * 60 * 1000;

function versionTokens(v: string): (string | number)[] {
  return v
    .split(/[.\-+]/)
    .filter((p) => p.length > 0)
    .map((p) => (/^\d+$/.test(p) ? Number(p) : p.toLowerCase()));
}

/** Newest first; releases sort before their pre-releases. */
export function compareVersionsDesc(a: string, b: string): number {
  const ta = versionTokens(a);
  const tb = versionTokens(b);
  const len = Math.max(ta.length, tb.length);
  for (let i = 0; i < len; i++) {
    const x = ta[i];
    const y = tb[i];
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return y - x;
    } else {
      const sx = String(x);
      const sy = String(y);
      if (sx !== sy) return sx < sy ? 1 : -1;
    }
  }
  return 0;
}

async function fabricVersions(mcVersion: string): Promise<LoaderVersionEntry[]> {
  const official = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}`;
  const mirror = `https://bmclapi2.bangbang93.com/fabric-meta/v2/versions/loader/${encodeURIComponent(mcVersion)}`;
  const raw = await fetchJsonAuto<
    Array<{ loader?: { version?: string; stable?: boolean }; version?: string; stable?: boolean }>
  >(official, mirror, 25_000);
  if (!Array.isArray(raw)) throw new Error('Fabric 版本列表格式异常');
  return raw
    .map((item) => {
      const version = String(item.loader?.version ?? item.version ?? '').trim();
      const stable = Boolean(item.loader?.stable ?? item.stable);
      return { version, stable };
    })
    .filter((item) => item.version)
    .sort((a, b) => compareVersionsDesc(a.version, b.version));
}

async function quiltVersions(mcVersion: string): Promise<LoaderVersionEntry[]> {
  const official = `https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(mcVersion)}`;
  const mirror = `https://bmclapi2.bangbang93.com/quilt-meta/v3/versions/loader/${encodeURIComponent(mcVersion)}`;
  const raw = await fetchJsonAuto<Array<{ loader?: { version?: string }; version?: string }>>(official, mirror, 25_000);
  if (!Array.isArray(raw)) throw new Error('Quilt 版本列表格式异常');
  return raw
    .map((item) => {
      const version = String(item.loader?.version ?? item.version ?? '').trim();
      return { version, stable: Boolean(version) && !/-(beta|alpha|pre|rc)/i.test(version) };
    })
    .filter((item) => item.version)
    .sort((a, b) => compareVersionsDesc(a.version, b.version));
}

interface ForgePromotions {
  promos?: Record<string, string>;
  promotions?: Record<string, string>;
}

async function fetchForgeStableMap(mcVersion: string): Promise<{ recommended?: string; latest?: string }> {
  try {
    const raw = await fetchJsonAuto<ForgePromotions>(
      'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json',
      'https://bmclapi2.bangbang93.com/forge/promotions_slim.json',
      20_000
    );
    const promos = raw.promos ?? raw.promotions ?? {};
    return { recommended: promos[`${mcVersion}-recommended`], latest: promos[`${mcVersion}-latest`] };
  } catch {
    return {};
  }
}

function parseMavenVersions(xml: string): string[] {
  const out: string[] = [];
  const re = /<version>([^<]+)<\/version>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml))) out.push(match[1].trim());
  return out;
}

async function forgeVersions(mcVersion: string): Promise<LoaderVersionEntry[]> {
  const official = 'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml';
  const mirror = 'https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/maven-metadata.xml';
  const xml = await fetchTextAuto(official, mirror, 40_000);
  const prefix = `${mcVersion}-`;
  const stableMap = await fetchForgeStableMap(mcVersion);
  const recommended = stableMap.recommended;
  const latest = stableMap.latest;
  return parseMavenVersions(xml)
    .filter((v) => v.startsWith(prefix))
    .map((v) => v.slice(prefix.length))
    .filter(Boolean)
    .map((version) => ({ version, stable: version === recommended || version === latest }))
    .sort((a, b) => compareVersionsDesc(a.version, b.version));
}

async function neoforgeVersions(mcVersion: string): Promise<LoaderVersionEntry[]> {
  const parts = mcVersion.split('.');
  let artifact: string;
  let match: (version: string) => string | null;
  if (mcVersion === '1.20.1') {
    // NeoForge for 1.20.1 lives under net.neoforged:forge, versions "1.20.1-47.x".
    artifact = 'net/neoforged/forge';
    match = (v) => (v.startsWith(`${mcVersion}-`) ? v.slice(mcVersion.length + 1) : null);
  } else {
    // 1.20.2+ -> neoforge 20.2.x, 1.21.1 -> 21.1.x
    const prefix = `${parts[1] ?? '0'}.${parts[2] ?? '0'}.`;
    artifact = 'net/neoforged/neoforge';
    match = (v) => (v.startsWith(prefix) ? v : null);
  }
  const official = `https://maven.neoforged.net/releases/${artifact}/maven-metadata.xml`;
  const mirror = `https://bmclapi2.bangbang93.com/maven/${artifact}/maven-metadata.xml`;
  const xml = await fetchTextAuto(official, mirror, 40_000);
  return parseMavenVersions(xml)
    .map((v) => match(v))
    .filter((v): v is string => Boolean(v))
    .map((version) => ({ version, stable: !/-(beta|alpha|pre|rc)/i.test(version) }))
    .sort((a, b) => compareVersionsDesc(a.version, b.version));
}

export async function getLoaderVersions(mcVersion: string, type: LoaderType): Promise<LoaderVersionEntry[]> {
  if (!mcVersion) throw new Error('缺少 mcVersion 参数');
  if (!isLoaderType(type) || type === 'vanilla') return [];
  const key = `${mcVersion}:${type}`;
  const hit = loaderCache.get(key);
  if (hit && Date.now() - hit.at < LOADER_TTL) return hit.data;
  let list: LoaderVersionEntry[] = [];
  switch (type) {
    case 'fabric':
      list = await fabricVersions(mcVersion);
      break;
    case 'quilt':
      list = await quiltVersions(mcVersion);
      break;
    case 'forge':
      list = await forgeVersions(mcVersion);
      break;
    case 'neoforge':
      list = await neoforgeVersions(mcVersion);
      break;
  }
  loaderCache.set(key, { at: Date.now(), data: list });
  return list;
}

/** LoaderOption[] – one group for the requested type (all types when omitted). */
export async function getLoaderOptions(mcVersion: string, type?: string): Promise<LoaderOption[]> {
  const types: LoaderType[] = type && isLoaderType(type) && type !== 'vanilla'
    ? [type]
    : ['fabric', 'quilt', 'forge', 'neoforge'];
  const options = await Promise.all(
    types.map(async (t) => ({
      type: t,
      name: loaderLabel(t),
      versions: (await getLoaderVersions(mcVersion, t)).map((v) => ({ version: v.version, stable: v.stable })),
    }))
  );
  return options;
}

/** Pick the requested loader version, else the newest stable (fallback newest). */
export async function resolveLoaderVersion(mcVersion: string, type: LoaderType, wanted?: string): Promise<string> {
  if (type === 'vanilla') return '';
  const list = await getLoaderVersions(mcVersion, type);
  if (wanted) {
    const found = list.find((v) => v.version === wanted);
    if (!found) throw new Error(`Minecraft ${mcVersion} 没有可用的 ${loaderLabel(type)} 版本 ${wanted}`);
    return found.version;
  }
  const stable = list.find((v) => v.stable);
  if (stable) return stable.version;
  if (list.length) return list[0].version;
  throw new Error(`未找到适用于 Minecraft ${mcVersion} 的 ${loaderLabel(type)} 版本`);
}

export async function getLoaderProfile(type: LoaderType, mcVersion: string, loaderVersion: string): Promise<VersionJson> {
  if (type === 'fabric') {
    const official = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`;
    const mirror = `https://bmclapi2.bangbang93.com/fabric-meta/v2/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`;
    return fetchJsonAuto<VersionJson>(official, mirror, 40_000);
  }
  if (type === 'quilt') {
    const official = `https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`;
    const mirror = `https://bmclapi2.bangbang93.com/quilt-meta/v3/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`;
    return fetchJsonAuto<VersionJson>(official, mirror, 40_000);
  }
  throw new Error(`${loaderLabel(type)} 安装信息需要通过安装器获取`);
}
