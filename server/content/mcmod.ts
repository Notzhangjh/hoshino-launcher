import type {
  ContentProject,
  ContentProjectDetail,
  ContentSearchQuery,
  ContentSearchResult,
  ContentType,
  ContentVersion,
} from '../../shared/types.js';
import { fetchText } from '../http.js';
import { curseforgeProject } from './curseforge.js';
import { modrinthProject } from './modrinth.js';

const BASE = 'https://www.mcmod.cn';
const SEARCH = 'https://search.mcmod.cn/s';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const FILTER_BY_TYPE: Record<string, string> = {
  mod: '1',
  modpack: '2',
  datapack: '3',
  resourcepack: '0',
  shader: '0',
  world: '0',
};

export interface McmodBridge {
  source: 'modrinth' | 'curseforge';
  /** Concrete project type derived from the bridge URL. */
  kind: ContentType;
  slug: string;
  url: string;
}

interface McmodInfo {
  id: string;
  title: string;
  subtitle: string;
  summary: string;
  iconUrl?: string;
  body: string;
  links: { label: string; url: string }[];
  bridge: McmodBridge | null;
  downloadUrl?: string;
}

function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number.parseInt(d, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

function stripHtml(input: string): string {
  return decodeEntities(
    input
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\[(?:ban:[^\]]+|h[1-6]=[^\]]*|b|\/b|i|\/i|u|\/u|url=[^\]]*|\/url|img[^\]]*)\]/gi, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function absolute(url: string): string {
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('/')) return `${BASE}${url}`;
  return url;
}

function decodeBridge(href: string): string | null {
  const m = /link\.mcmod\.cn\/target\/([A-Za-z0-9+/=_-]+)/.exec(href);
  if (!m) {
    if (/^https?:\/\//.test(href) && /(curseforge\.com|modrinth\.com)/i.test(href)) return href;
    return null;
  }
  try {
    const raw = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(raw, 'base64').toString('utf8').trim();
    return /^https?:\/\//.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function bridgeFromUrl(url: string): McmodBridge | null {
  const mr = /modrinth\.com\/(mod|resourcepack|shader|modpack|datapack)\/([^/?#]+)/i.exec(url);
  if (mr) {
    const kind = (mr[1] === 'shader' ? 'shader' : mr[1]) as ContentType;
    return { source: 'modrinth', kind, slug: decodeURIComponent(mr[2]), url };
  }
  const cf = /curseforge\.com\/minecraft\/(mc-mods|texture-packs|shaders|modpacks|worlds)\/([^/?#]+)/i.exec(url);
  if (cf) {
    const kindMap: Record<string, ContentType> = {
      'mc-mods': 'mod',
      'texture-packs': 'resourcepack',
      shaders: 'shader',
      modpacks: 'modpack',
      worlds: 'world',
    };
    return { source: 'curseforge', kind: kindMap[cf[1].toLowerCase()] ?? 'mod', slug: decodeURIComponent(cf[2]), url };
  }
  return null;
}

async function fetchPage(id: string): Promise<string> {
  const classId = id.replace(/\D/g, '');
  if (!classId) throw new Error('MC百科项目 ID 必须为数字');
  try {
    return await fetchText(`${BASE}/class/${classId}.html`, {
      headers: { Accept: 'text/html', Referer: `${BASE}/` },
      timeoutMs: 20000,
    });
  } catch (e) {
    const msg = (e as Error).message;
    if (msg.includes('HTTP 404')) throw new Error(`MC百科上找不到 class/${classId}`);
    throw new Error(`MC百科页面获取失败：${msg}`);
  }
}

function parseInfo(id: string, html: string): McmodInfo {
  const classId = id.replace(/\D/g, '');
  const titleIndex = html.indexOf('class="class-title"');
  const titleBlock = titleIndex >= 0 ? html.slice(titleIndex, titleIndex + 4000) : html.slice(0, 4000);
  const title = stripHtml(/<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(titleBlock)?.[1] ?? '');
  const subtitle = stripHtml(/<h4[^>]*>([\s\S]*?)<\/h4>/i.exec(titleBlock)?.[1] ?? '');
  const summary = decodeEntities(/<meta[^>]+name="description"[^>]+content="([^"]*)"/i.exec(html)?.[1] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const cover = /<div class="class-cover-image"[\s\S]{0,600}?<img[^>]+src="([^"]+)"/i.exec(html)?.[1];
  const bodyStart = html.search(/class="text-area common-text/);
  let body = '';
  if (bodyStart >= 0) {
    const tail = html.slice(bodyStart);
    const end = tail.search(/class="common-text-title common-text-title-2"/);
    body = stripHtml(tail.slice(0, end > 0 ? end : Math.min(tail.length, 12000))).slice(0, 6000);
  }
  if (!body) body = summary;

  const links: { label: string; url: string }[] = [];
  const seen = new Set<string>();
  const bridgeCandidates: string[] = [];
  for (const m of html.matchAll(/href="([^"]+)"/gi)) {
    const decoded = decodeBridge(decodeEntities(m[1]));
    if (!decoded || seen.has(decoded)) continue;
    seen.add(decoded);
    bridgeCandidates.push(decoded);
    const label = /modrinth\.com/i.test(decoded)
      ? 'Modrinth'
      : /curseforge\.com/i.test(decoded)
        ? 'CurseForge'
        : /github\.com/i.test(decoded)
          ? 'GitHub'
          : /discord/i.test(decoded)
            ? 'Discord'
            : '外部链接';
    links.push({ label, url: decoded });
  }
  let bridge: McmodBridge | null = null;
  for (const url of bridgeCandidates) {
    const b = bridgeFromUrl(url);
    if (b) {
      bridge = b;
      break;
    }
  }

  const downloadMatch = /\/download\/(\d+)\.html/i.exec(html);
  const downloadUrl = downloadMatch ? `${BASE}/download/${downloadMatch[1]}.html` : undefined;

  return {
    id: classId,
    title: title || subtitle || `MC百科项目 ${classId}`,
    subtitle,
    summary,
    iconUrl: cover ? absolute(cover) : undefined,
    body,
    links,
    bridge,
    downloadUrl,
  };
}

function baseProject(info: McmodInfo, type: ContentType): ContentProject {
  return {
    id: info.id,
    source: 'mcmod',
    type,
    slug: info.id,
    title: info.title,
    description: info.summary || info.body.slice(0, 160),
    author: 'MC百科',
    iconUrl: info.iconUrl,
    downloads: 0,
    follows: 0,
    categories: [],
    gameVersions: [],
    loaders: [],
    url: `${BASE}/class/${info.id}.html`,
    links: info.links,
    mcmodId: info.id,
  };
}

export async function mcmodSearch(query: ContentSearchQuery): Promise<ContentSearchResult> {
  const limit = Math.min(Math.max(query.limit ?? 20, 1), 50);
  const offset = Math.max(query.offset ?? 0, 0);
  const keyword = (query.query ?? '').trim();
  if (!keyword) return { hits: [], offset, limit, total: 0, source: 'mcmod' };
  const filter = FILTER_BY_TYPE[query.type] ?? '0';
  const page = Math.floor(offset / limit) + 1;
  const url = `${SEARCH}?key=${encodeURIComponent(keyword)}&site=&filter=${filter}${page > 1 ? `&page=${page}` : ''}`;
  const chunksOf = (text: string): string[] => text.split('<div class="result-item">').slice(1);
  const blocked = /(访问过于频繁|请求过于频繁|安全验证|人机验证|请稍后再试|滑动验证)/;
  let html = '';
  let chunks: string[] = [];
  let lastError: Error | null = null;
  // MC百科偶发返回无结果/验证页（限流），失败重试两轮；明确“没有找到”时不再重试。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      html = await fetchText(url, { headers: { Accept: 'text/html', Referer: `${BASE}/` }, timeoutMs: 20000 });
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
      await sleep(500 * (attempt + 1));
      continue;
    }
    chunks = chunksOf(html);
    if (chunks.length > 0 || /没有找到|未找到|暂无/.test(html)) break;
    if (blocked.test(html)) {
      lastError = new Error('MC百科访问过于频繁，请稍后重试');
      await sleep(800 * (attempt + 1));
      continue;
    }
    await sleep(500 * (attempt + 1));
  }
  if (chunks.length === 0) {
    if (lastError) throw new Error(`MC百科搜索失败：${lastError.message}`);
    if (blocked.test(html)) throw new Error('MC百科访问过于频繁，请稍后重试');
  }
  const hits: ContentProject[] = [];
  for (const chunk of chunks) {
    const headEnd = chunk.indexOf('<div class="body"');
    const head = headEnd > 0 ? chunk.slice(0, headEnd) : chunk;
    const anchor = /<a[^>]+href="([^"]*\/class\/(\d+)\.html)"[^>]*>([\s\S]*?)<\/a>/i.exec(head);
    if (!anchor) continue;
    const id = anchor[2];
    const title = stripHtml(anchor[3]) || `class/${id}`;
    const category = stripHtml(/<div class="class-category">([\s\S]*?)<\/div>/i.exec(head)?.[1] ?? '');
    const kind: ContentType = /整合包/.test(category)
      ? 'modpack'
      : /材质/.test(category)
        ? 'resourcepack'
        : /光影/.test(category)
          ? 'shader'
          : /数据/.test(category)
            ? 'datapack'
            : /模组/.test(category)
              ? 'mod'
              : query.type;
    const bodyHtml = /<div class="body">([\s\S]*?)<\/div>/i.exec(chunk)?.[1] ?? '';
    const description = stripHtml(bodyHtml).replace(/\s+/g, ' ').slice(0, 220);
    hits.push({
      id,
      source: 'mcmod',
      type: kind,
      slug: id,
      title,
      description,
      author: 'MC百科',
      downloads: 0,
      follows: 0,
      categories: category ? [category] : [],
      gameVersions: [],
      loaders: [],
      url: `${BASE}/class/${id}.html`,
      mcmodId: id,
    });
  }

  const totalMatch = /共\s*(?:<[^>]+>)?(\d+)\s*(?:个|条)/.exec(html);
  const total = totalMatch ? Number(totalMatch[1]) : hits.length;
  return { hits: hits.slice(0, limit), offset, limit, total, source: 'mcmod' };
}

export async function resolveMcmodBridge(id: string): Promise<McmodBridge | null> {
  const html = await fetchPage(id);
  return parseInfo(id, html).bridge;
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of tag.matchAll(/([a-zA-Z0-9-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function parseDownloadVersions(html: string, downloadUrl: string): ContentVersion[] {
  const versions: ContentVersion[] = [];
  const rows = /<tr\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/tr>/gi;
  for (const match of html.matchAll(rows)) {
    if (!/\bdata-md5\s*=/.test(match[1])) continue;
    const attrs = parseAttributes(match[1]);
    const filename = attrs['data-filename']?.trim();
    if (!filename) continue;
    const suffix = attrs['data-suffix']?.trim() || 'jar';
    const fullName = `${filename}.${suffix}`;
    const head = attrs['data-head'] || '';
    const loaders: string[] = [];
    for (const title of head.matchAll(/title="([^"]+)"/gi)) {
      const value = decodeEntities(title[1]).toLowerCase().replace(/\s+/g, '');
      if (['fabric', 'forge', 'neoforge', 'quilt'].includes(value) && !loaders.includes(value)) {
        loaders.push(value);
      }
    }
    const gameVersions = (attrs['data-version'] || '')
      .split(/[\/,]+/)
      .map((value) => value.trim())
      .filter(Boolean);
    const date = /(\d{4}-\d{2}-\d{2})/.exec(match[2])?.[1];
    const id = attrs['data-id'] || attrs['data-md5'] || fullName;
    versions.push({
      id: `mcmod-${id}`,
      name: fullName,
      versionNumber: fullName,
      gameVersions,
      loaders,
      datePublished: date ? `${date}T00:00:00.000Z` : '',
      downloads: 0,
      files: [],
      dependencies: [],
      externalUrl: downloadUrl,
    });
  }
  return versions.slice(0, 800);
}

async function fetchDownloadVersions(downloadUrl: string): Promise<ContentVersion[]> {
  try {
    const html = await fetchText(downloadUrl, {
      headers: { Accept: 'text/html', Referer: `${BASE}/` },
      timeoutMs: 25000,
    });
    return parseDownloadVersions(html, downloadUrl);
  } catch {
    return [];
  }
}

export async function mcmodProject(
  id: string,
  filters?: { gameVersion?: string; loader?: string },
): Promise<ContentProjectDetail> {
  const classId = id.replace(/\D/g, '');
  if (!classId) throw new Error('MC百科项目 ID 必须为数字');
  const html = await fetchPage(classId);
  const info = parseInfo(classId, html);

  if (info.bridge) {
    try {
      const bridged: ContentProjectDetail =
        info.bridge.source === 'modrinth'
          ? await modrinthProject(info.bridge.slug)
          : await curseforgeProject(info.bridge.slug, info.bridge.kind);
      return {
        ...bridged,
        id: classId,
        source: 'mcmod',
        title: info.title || bridged.title,
        description: info.summary || bridged.description,
        body: [info.body, bridged.body].filter(Boolean).join('\n\n---\n\n'),
        iconUrl: info.iconUrl ?? bridged.iconUrl,
        url: `${BASE}/class/${classId}.html`,
        mcmodId: classId,
        downloadUrl: info.downloadUrl,
        links: [...info.links, ...(bridged.links ?? [])].filter(
          (l, i, arr) => arr.findIndex((x) => x.url === l.url) === i,
        ),
        versions: bridged.versions,
      };
    } catch {
      // Bridge failed (CF without key / network); still return the MC百科 page below.
    }
  }

  const downloadUrl = info.downloadUrl ?? `${BASE}/download/${classId}.html`;
  const nativeVersions = await fetchDownloadVersions(downloadUrl);
  const targetVersion = filters?.gameVersion?.trim();
  const targetLoader = filters?.loader?.trim().toLowerCase();
  let versions = nativeVersions;
  if (targetVersion) {
    const byVersion = versions.filter((v) => v.gameVersions.includes(targetVersion));
    if (byVersion.length > 0) versions = byVersion;
  }
  if (targetLoader) {
    const byLoader = versions.filter(
      (v) => v.loaders.length === 0 || v.loaders.includes(targetLoader),
    );
    if (byLoader.length > 0) versions = byLoader;
  }

  const base = baseProject(info, 'mod');
  return {
    ...base,
    body: info.body,
    downloadUrl,
    versions,
  };
}
