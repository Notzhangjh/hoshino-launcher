import type {
  ContentDependency,
  ContentFile,
  ContentProject,
  ContentProjectDetail,
  ContentSearchQuery,
  ContentSearchResult,
  ContentType,
  ContentVersion,
} from '../../shared/types.js';
import { getSettings } from '../config.js';
import { fetchJson } from '../http.js';

const API = 'https://api.curseforge.com/v1';
const GAME_ID = 432;

interface CfCategory {
  id: number;
  name: string;
  slug: string;
}

interface CfAuthor {
  id: number;
  name: string;
}

interface CfLogo {
  thumbnailUrl?: string;
  url?: string;
}

interface CfFile {
  id: number;
  displayName: string;
  fileName: string;
  fileDate: string;
  fileLength: number;
  downloadCount: number;
  downloadUrl: string | null;
  gameVersions: string[];
  dependencies?: { modId: number; relationType: number }[];
  hashes?: { value: string; algo: number }[];
}

interface CfMod {
  id: number;
  name: string;
  slug: string;
  summary: string;
  downloadCount: number;
  dateModified: string;
  dateCreated: string;
  logo?: CfLogo;
  authors?: CfAuthor[];
  categories?: CfCategory[];
  links?: { websiteUrl?: string; sourceUrl?: string; wikiUrl?: string; issuesUrl?: string };
  latestFiles?: CfFile[];
  latestFilesIndexes?: { gameVersion: string; modLoader: number }[];
}

interface CfSearchResponse {
  data: CfMod[];
  pagination: { index: number; pageSize: number; resultCount: number; totalCount: number };
}

export const CF_CLASS_IDS: Record<string, number> = {
  mod: 6,
  resourcepack: 12,
  shader: 6552,
  modpack: 4471,
  datapack: 6945,
  world: 17,
};

export const CF_LOADER_IDS: Record<string, number> = {
  forge: 1,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
  liteloader: 3,
};

const CF_PATH_BY_TYPE: Record<string, string> = {
  mod: 'mc-mods',
  resourcepack: 'texture-packs',
  shader: 'shaders',
  modpack: 'modpacks',
  world: 'worlds',
};

const TYPE_BY_CF_PATH: Record<string, ContentType> = {
  'mc-mods': 'mod',
  'texture-packs': 'resourcepack',
  shaders: 'shader',
  modpacks: 'modpack',
  worlds: 'world',
};

const ALL_CF_PATHS = ['mc-mods', 'texture-packs', 'shaders', 'modpacks', 'worlds'];

const LOADER_NAMES = ['forge', 'fabric', 'neoforge', 'quilt', 'liteloader'];

export function hasCurseForgeKey(): boolean {
  return !!getSettings().cfApiKey?.trim();
}

/** Accept a project URL, slug, `mc-mods/slug`, or numeric id. */
export function parseCurseForgeRef(value: string, typeHint?: ContentType): { ref: string; type?: ContentType } {
  const raw = value.trim();
  if (!raw) return { ref: '', type: typeHint };
  const path = /curseforge\.com\/minecraft\/(mc-mods|texture-packs|shaders|modpacks|worlds)\/([^/?#]+)/i.exec(raw);
  if (path) {
    return {
      ref: decodeURIComponent(path[2]),
      type: typeHint ?? TYPE_BY_CF_PATH[path[1].toLowerCase()],
    };
  }
  if (/^https?:\/\//i.test(raw)) {
    const last = raw.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '';
    return { ref: decodeURIComponent(last), type: typeHint };
  }
  if (raw.includes('/')) {
    const parts = raw.split('/').filter(Boolean);
    return { ref: decodeURIComponent(parts[parts.length - 1] ?? raw), type: typeHint };
  }
  return { ref: raw, type: typeHint };
}

/** Test a CurseForge API key against the official games endpoint. */
export async function testCurseForgeKey(apiKey?: string): Promise<{ ok: boolean; message?: string; error?: string }> {
  const key = (apiKey ?? getSettings().cfApiKey ?? '').trim();
  if (!key) return { ok: false, error: '请先填写 CurseForge API Key' };
  try {
    // A cache-busting query keeps this an origin check: cached game responses
    // could otherwise make an invalid key look valid.
    const res = await fetchJson<{ data?: { id?: number } }>(`${API}/games/${GAME_ID}?cb=${Date.now()}`, {
      headers: { 'x-api-key': key, Accept: 'application/json', 'Cache-Control': 'no-cache' },
      timeoutMs: 15000,
      retries: 0,
    });
    if (res.data?.id !== GAME_ID) return { ok: false, error: 'CurseForge 返回了意外的结果，请稍后再试。' };
    return { ok: true, message: 'CurseForge 已连接' };
  } catch (e) {
    const msg = (e as Error).message;
    if (msg.includes('HTTP 403') || msg.includes('HTTP 401')) {
      return { ok: false, error: 'API Key 无效或没有权限，请重新复制 CurseForge Console 里的 Key。' };
    }
    if (msg.includes('HTTP 429')) {
      return { ok: false, error: 'API Key 可用，但当前请求太频繁，请稍后再试。' };
    }
    return { ok: false, error: `连接 CurseForge 失败：${msg}` };
  }
}

/** CurseForge CDN direct link, derived from the file id (works without an API key). */
export function cfFileUrl(fileId: number | string, name: string): string {
  const id = typeof fileId === 'number' ? fileId : Number.parseInt(fileId, 10);
  if (!Number.isFinite(id) || !name) return '';
  const dir = Math.floor(id / 1000);
  const rem = id % 1000;
  return `https://mediafilez.forgecdn.net/files/${dir}/${rem}/${encodeURIComponent(name)}`;
}

function apiHeaders(): Record<string, string> {
  return { 'x-api-key': getSettings().cfApiKey.trim(), Accept: 'application/json' };
}

function extractSlug(url: string | undefined): string {
  if (!url) return '';
  const m = /curseforge\.com\/minecraft\/(?:mc-mods|texture-packs|shaders|modpacks|worlds)\/([^/?#]+)/i.exec(url);
  return m ? m[1] : url.split('/').filter(Boolean).pop() ?? '';
}

function mapMod(mod: CfMod, typeHint?: ContentType): ContentProject {
  const type = typeHint ?? 'mod';
  const loaders = new Set<string>();
  for (const c of mod.categories ?? []) {
    const name = c.name.toLowerCase();
    if (LOADER_NAMES.includes(name)) loaders.add(name);
  }
  const gameVersions = new Set<string>();
  for (const f of mod.latestFilesIndexes ?? []) if (f.gameVersion) gameVersions.add(f.gameVersion);
  for (const f of mod.latestFiles ?? []) for (const v of f.gameVersions ?? []) if (/^\d/.test(v)) gameVersions.add(v);
  return {
    id: String(mod.id),
    source: 'curseforge',
    type,
    slug: mod.slug,
    title: mod.name,
    description: mod.summary,
    author: mod.authors?.map((a) => a.name).join(', ') || 'CurseForge',
    iconUrl: mod.logo?.thumbnailUrl ?? mod.logo?.url,
    downloads: mod.downloadCount ?? 0,
    follows: 0,
    categories: (mod.categories ?? []).map((c) => c.name),
    gameVersions: [...gameVersions],
    loaders: [...loaders],
    updatedAt: mod.dateModified,
    url: `https://www.curseforge.com/minecraft/${CF_PATH_BY_TYPE[type] ?? 'mc-mods'}/${mod.slug}`,
  };
}

function mapFile(file: CfFile): ContentVersion {
  const gameVersions = (file.gameVersions ?? []).filter((v) => /^\d/.test(v));
  const loaders = (file.gameVersions ?? []).filter((v) => LOADER_NAMES.includes(v.toLowerCase()));
  const dependencies: ContentDependency[] = (file.dependencies ?? []).map((d) => ({
    projectId: String(d.modId),
    name: `CurseForge 项目 ${d.modId}`,
    type:
      d.relationType === 3 ? 'required' : d.relationType === 2 ? 'optional' : d.relationType === 5 ? 'incompatible' : 'embedded',
    source: 'curseforge',
  }));
  const files: ContentFile[] = [
    {
      name: file.fileName,
      url: file.downloadUrl || cfFileUrl(file.id, file.fileName),
      size: file.fileLength ?? 0,
      sha1: file.hashes?.find((h) => h.algo === 1)?.value,
      id: String(file.id),
    },
  ];
  return {
    id: String(file.id),
    name: file.displayName || file.fileName,
    versionNumber: file.displayName || file.fileName,
    gameVersions,
    loaders,
    datePublished: file.fileDate,
    downloads: file.downloadCount ?? 0,
    files,
    dependencies,
  };
}

async function resolveCfId(idOrSlug: string): Promise<number> {
  if (/^\d+$/.test(idOrSlug)) return Number(idOrSlug);
  const params = new URLSearchParams({ gameId: String(GAME_ID), slug: idOrSlug, pageSize: '5' });
  const res = await fetchJson<CfSearchResponse>(`${API}/mods/search?${params}`, { headers: apiHeaders() });
  const hit = res.data?.[0];
  if (!hit) throw new Error(`CurseForge 上找不到项目「${idOrSlug}」`);
  return hit.id;
}

export async function curseforgeSearch(query: ContentSearchQuery): Promise<ContentSearchResult> {
  const limit = Math.min(Math.max(query.limit ?? 20, 1), 50);
  const offset = Math.max(query.offset ?? 0, 0);
  const rawQuery = (query.query ?? '').trim();

  // A pasted project link can be resolved directly, with or without an API key.
  if (rawQuery && /curseforge\.com\//i.test(rawQuery)) {
    const parsed = parseCurseForgeRef(rawQuery, query.type);
    if (!parsed.ref) throw new Error('没能从链接里识别出 CurseForge 项目，请粘贴完整的项目地址。');
    const detail = await curseforgeProject(parsed.ref, parsed.type ?? query.type);
    return {
      hits: [detail],
      offset: 0,
      limit: 1,
      total: 1,
      source: 'curseforge',
    };
  }

  if (!hasCurseForgeKey()) {
    const fallback = await cfwidgetSingleHit(query);
    if (fallback) return fallback;
    throw new Error(
      'CurseForge 搜索需要 API Key：点击「连接 CurseForge」填入 Key；没有 Key 时也可以直接把 CurseForge 项目链接或 slug 粘贴到搜索框里下载。',
    );
  }

  const sortField = query.sort === 'downloads' ? 6 : query.sort === 'updated' ? 3 : query.sort === 'newest' ? 11 : 2;
  const params = new URLSearchParams({
    gameId: String(GAME_ID),
    classId: String(CF_CLASS_IDS[query.type] ?? 6),
    searchFilter: query.query ?? '',
    sortField: String(sortField),
    sortOrder: 'desc',
    index: String(offset),
    pageSize: String(limit),
  });
  if (query.gameVersion) params.set('gameVersion', query.gameVersion);
  if (query.loader && CF_LOADER_IDS[query.loader.toLowerCase()]) {
    params.set('modLoaderType', String(CF_LOADER_IDS[query.loader.toLowerCase()]));
  }
  if (query.category) params.set('categoryId', query.category);
  try {
    const res = await fetchJson<CfSearchResponse>(`${API}/mods/search?${params}`, { headers: apiHeaders() });
    return {
      hits: (res.data ?? []).map((m) => mapMod(m, query.type)),
      offset: res.pagination?.index ?? offset,
      limit: res.pagination?.pageSize ?? limit,
      total: res.pagination?.totalCount ?? 0,
      source: 'curseforge',
    };
  } catch (e) {
    // Some organization keys can read games/mods/files but are refused by the
    // keyword-search endpoint. Still resolve an exact slug so downloading works.
    const fallback = await cfwidgetSingleHit(query).catch(() => null);
    if (fallback) return fallback;
    const msg = (e as Error).message;
    if (msg.includes('HTTP 403')) {
      throw new Error(
        'CurseForge 拒绝了关键词搜索请求；连接、项目详情和下载接口仍可用。请粘贴 CurseForge 项目链接或 slug（例如 sodium）；如果仍需关键词搜索，请在 CurseForge Console 检查这把 Key 的权限或重新生成。',
      );
    }
    if (msg.includes('HTTP 429')) throw new Error('CurseForge API 请求过于频繁，请稍后重试。');
    throw new Error(`CurseForge 搜索失败：${msg}`);
  }
}

/** Headers for CurseForge CDN downloads when the user has an API key. */
export function cfDownloadHeaders(): Record<string, string> {
  const key = getSettings().cfApiKey?.trim();
  return key ? { 'x-api-key': key } : {};
}

/** Without a key we can still resolve an exact slug through the public cfwidget mirror. */
async function cfwidgetSingleHit(query: ContentSearchQuery): Promise<ContentSearchResult | null> {
  const raw = (query.query ?? '').trim();
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(raw)) return null;
  const parsed = parseCurseForgeRef(raw, query.type);
  try {
    const detail = await cfwidgetProject(parsed.ref, parsed.type ?? query.type);
    return {
      hits: [detail],
      offset: 0,
      limit: 1,
      total: 1,
      source: 'curseforge',
    };
  } catch {
    return null;
  }
}

interface CfWidgetFile {
  id: number;
  url?: string;
  display: string;
  name: string;
  type?: string;
  version?: string;
  filesize?: number;
  versions?: string[];
  downloads?: number;
  uploaded_at?: string;
}

interface CfWidget {
  id: number;
  title: string;
  summary?: string;
  description?: string;
  game?: string;
  type?: string;
  urls?: { curseforge?: string; project?: string };
  thumbnail?: string;
  created_at?: string;
  downloads?: { monthly?: number; total?: number };
  categories?: (string | { name?: string })[];
  members?: { title?: string; name?: string; username?: string }[];
  files?: CfWidgetFile[];
  versions?: Record<string, CfWidgetFile[]>;
}

async function fetchCfWidget(idOrSlug: string, typeHint?: ContentType): Promise<CfWidget> {
  const first = typeHint ? CF_PATH_BY_TYPE[typeHint] : undefined;
  const paths = first ? [first, ...ALL_CF_PATHS.filter((p) => p !== first)] : ALL_CF_PATHS;
  let lastError = '';
  for (const p of paths) {
    try {
      return await fetchJson<CfWidget>(`https://api.cfwidget.com/minecraft/${p}/${encodeURIComponent(idOrSlug)}`, {
        timeoutMs: 15000,
      });
    } catch (e) {
      lastError = (e as Error).message;
      if (!lastError.includes('HTTP 404')) break;
    }
  }
  throw new Error(`cfwidget 查询失败：${lastError || '未知错误'}`);
}

function cfwidgetType(w: CfWidget, hint?: ContentType): ContentType {
  if (hint) return hint;
  const m = /curseforge\.com\/minecraft\/([^/]+)/i.exec(w.urls?.curseforge ?? '');
  return (m && TYPE_BY_CF_PATH[m[1]]) || 'mod';
}

function cfwidgetVersions(w: CfWidget): ContentVersion[] {
  const files: CfWidgetFile[] = [];
  const seen = new Set<number>();
  const push = (f: CfWidgetFile) => {
    if (!f || seen.has(f.id)) return;
    seen.add(f.id);
    files.push(f);
  };
  for (const f of w.files ?? []) push(f);
  for (const list of Object.values(w.versions ?? {})) for (const f of list ?? []) push(f);
  const now = new Date(0).toISOString();
  return files
    .sort((a, b) => ((a.uploaded_at ?? '') < (b.uploaded_at ?? '') ? 1 : -1))
    .map((f) => {
      const allVersions = f.versions ?? [];
      return {
        id: String(f.id),
        name: f.display || f.name,
        versionNumber: f.display || f.name,
        gameVersions: allVersions.filter((v) => /^\d/.test(v)),
        loaders: allVersions.filter((v) => LOADER_NAMES.includes(v.toLowerCase())),
        datePublished: f.uploaded_at ?? now,
        downloads: f.downloads ?? 0,
        files: [
          {
            name: f.name,
            url: cfFileUrl(f.id, f.name),
            size: f.filesize ?? 0,
            id: String(f.id),
          },
        ],
        dependencies: [] as ContentDependency[],
      };
    });
}

export async function curseforgeProject(
  idOrSlug: string,
  typeHint?: ContentType,
  filters?: { gameVersion?: string; loader?: string },
): Promise<ContentProjectDetail> {
  const parsed = parseCurseForgeRef(idOrSlug, typeHint);
  idOrSlug = parsed.ref;
  typeHint = parsed.type ?? typeHint;
  if (!idOrSlug) throw new Error('CurseForge 项目链接或 slug 不能为空');
  if (hasCurseForgeKey()) {
    try {
      const id = await resolveCfId(idOrSlug);
      const det = await fetchJson<{ data: CfMod }>(`${API}/mods/${id}`, { headers: apiHeaders() });
      const mod = det.data;
      const type = typeHint ?? 'mod';
      // CurseForge files are paginated, 50 per page. Passing the instance's
      // game version/loader keeps old versions (1.20.1 etc.) reachable without
      // walking thousands of files for big projects like JEI.
      const fileQuery = new URLSearchParams({ pageSize: '50' });
      if (filters?.gameVersion) fileQuery.set('gameVersion', filters.gameVersion);
      const loaderId = filters?.loader ? CF_LOADER_IDS[filters.loader.toLowerCase()] : undefined;
      if (loaderId) fileQuery.set('modLoaderType', String(loaderId));
      const files: CfFile[] = [];
      let total = 0;
      const maxPages = filters?.gameVersion ? 20 : 10;
      for (let page = 0; page < maxPages; page++) {
        fileQuery.set('index', String(page * 50));
        const filesRes = await fetchJson<{ data: CfFile[]; pagination?: { totalCount: number } }>(
          `${API}/mods/${id}/files?${fileQuery.toString()}`,
          { headers: apiHeaders() },
        );
        const batch = filesRes.data ?? [];
        files.push(...batch);
        total = filesRes.pagination?.totalCount ?? files.length;
        if (batch.length < 50 || files.length >= total) break;
      }
      const versions = files
        .map((f) => mapFile(f))
        .sort((a, b) => (a.datePublished < b.datePublished ? 1 : -1));
      const links: { label: string; url: string }[] = [];
      if (mod.links?.sourceUrl) links.push({ label: '源码', url: mod.links.sourceUrl });
      if (mod.links?.issuesUrl) links.push({ label: '问题反馈', url: mod.links.issuesUrl });
      if (mod.links?.wikiUrl) links.push({ label: 'Wiki', url: mod.links.wikiUrl });
      return {
        ...mapMod(mod, type),
        links,
        body: mod.summary,
        versions,
        url: `https://www.curseforge.com/minecraft/${CF_PATH_BY_TYPE[type] ?? 'mc-mods'}/${mod.slug}`,
      };
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.includes('HTTP 404')) throw new Error(`CurseForge 上找不到项目「${idOrSlug}」`);
      // fall through to the public mirror so a bad key still shows something useful
    }
  }
  return cfwidgetProject(idOrSlug, typeHint);
}

export async function cfwidgetProject(idOrSlug: string, typeHint?: ContentType): Promise<ContentProjectDetail> {
  const parsed = parseCurseForgeRef(idOrSlug, typeHint);
  idOrSlug = parsed.ref;
  typeHint = parsed.type ?? typeHint;
  const w = await fetchCfWidget(idOrSlug, typeHint);
  const type = cfwidgetType(w, typeHint);
  const slug = extractSlug(w.urls?.curseforge) || String(w.id);
  const cats = (w.categories ?? [])
    .map((c) => (typeof c === 'string' ? c : c.name ?? ''))
    .filter(Boolean);
  return {
    id: String(w.id),
    source: 'curseforge',
    type,
    slug,
    title: w.title,
    description: w.summary ?? '',
    author: w.members?.[0]?.username || w.members?.[0]?.name || w.members?.[0]?.title || 'CurseForge',
    iconUrl: w.thumbnail?.startsWith('http') ? w.thumbnail : w.thumbnail ? `https:${w.thumbnail}` : undefined,
    downloads: w.downloads?.total ?? 0,
    follows: 0,
    categories: cats,
    gameVersions: Object.keys(w.versions ?? {}),
    loaders: [],
    updatedAt: w.created_at,
    url: w.urls?.curseforge ?? `https://www.curseforge.com/minecraft/${CF_PATH_BY_TYPE[type] ?? 'mc-mods'}/${slug}`,
    body: w.description || w.summary || '',
    versions: cfwidgetVersions(w),
  };
}
