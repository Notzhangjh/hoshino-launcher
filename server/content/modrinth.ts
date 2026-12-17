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
import { fetchJson } from '../http.js';

const API = 'https://api.modrinth.com/v2';

interface MrSearchHit {
  project_id: string;
  project_type: string;
  slug: string;
  author: string;
  title: string;
  description: string;
  categories: string[];
  display_categories?: string[];
  versions: string[];
  downloads: number;
  follows: number;
  icon_url: string | null;
  date_modified: string;
  latest_version?: string;
}

interface MrSearchResponse {
  hits: MrSearchHit[];
  offset: number;
  limit: number;
  total_hits: number;
}

interface MrVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  game_versions: string[];
  loaders: string[];
  date_published: string;
  downloads: number;
  version_type: string;
  files: {
    id: string;
    hashes: { sha1?: string; sha512?: string };
    url: string;
    filename: string;
    primary: boolean;
    size: number;
  }[];
  dependencies: {
    project_id: string | null;
    version_id: string | null;
    dependency_type: 'required' | 'optional' | 'incompatible' | 'embedded';
  }[];
}

interface MrProject {
  id: string;
  slug: string;
  project_type: string;
  title: string;
  description: string;
  body: string;
  categories: string[];
  additional_categories?: string[];
  client_side?: string;
  server_side?: string;
  downloads: number;
  followers: number;
  icon_url: string | null;
  updated: string;
  game_versions: string[];
  loaders: string[];
  source_url?: string | null;
  issues_url?: string | null;
  wiki_url?: string | null;
  discord_url?: string | null;
}

const TYPE_MAP: Record<string, ContentType> = {
  mod: 'mod',
  shader: 'shader',
  resourcepack: 'resourcepack',
  modpack: 'modpack',
  datapack: 'datapack',
  world: 'world',
};

export function modrinthType(projectType: string): ContentType {
  return TYPE_MAP[projectType] ?? 'mod';
}

function mapHit(hit: MrSearchHit): ContentProject {
  return {
    id: hit.project_id,
    source: 'modrinth',
    type: modrinthType(hit.project_type),
    slug: hit.slug,
    title: hit.title,
    description: hit.description,
    author: hit.author || '未知作者',
    iconUrl: hit.icon_url ?? undefined,
    downloads: hit.downloads,
    follows: hit.follows,
    categories: hit.display_categories?.length ? hit.display_categories : hit.categories,
    gameVersions: hit.versions ?? [],
    loaders: hit.categories?.filter((c) => ['fabric', 'forge', 'neoforge', 'quilt', 'liteloader', 'rift'].includes(c)) ?? [],
    updatedAt: hit.date_modified,
    url: `https://modrinth.com/${hit.project_type}/${hit.slug}`,
  };
}

const SORT_MAP: Record<string, string> = {
  relevance: 'relevance',
  downloads: 'downloads',
  updated: 'updated',
  newest: 'newest',
};

export async function modrinthSearch(query: ContentSearchQuery): Promise<ContentSearchResult> {
  const limit = Math.min(Math.max(query.limit ?? 20, 1), 50);
  const offset = Math.max(query.offset ?? 0, 0);
  const facets: string[][] = [[`project_type:${query.type === 'shader' ? 'shader' : query.type}`]];
  if (query.gameVersion) facets.push([`versions:${query.gameVersion}`]);
  if (query.loader && ['mod', 'modpack', 'datapack'].includes(query.type)) {
    facets.push([`categories:${query.loader.toLowerCase()}`]);
  }
  if (query.category) facets.push([`categories:${query.category}`]);

  const params = new URLSearchParams({
    query: query.query ?? '',
    limit: String(limit),
    offset: String(offset),
    index: SORT_MAP[query.sort ?? 'relevance'] ?? 'relevance',
    facets: JSON.stringify(facets),
  });
  const data = await fetchJson<MrSearchResponse>(`${API}/search?${params}`);
  return {
    hits: (data.hits ?? []).map(mapHit),
    offset: data.offset ?? offset,
    limit: data.limit ?? limit,
    total: data.total_hits ?? 0,
    source: 'modrinth',
  };
}

function mapVersion(v: MrVersion, depNames: Map<string, string>): ContentVersion {
  const files: ContentFile[] = (v.files ?? []).map((f) => ({
    name: f.filename,
    url: f.url,
    size: f.size,
    sha1: f.hashes?.sha1,
    id: f.id,
    primary: f.primary,
  }));
  const dependencies: ContentDependency[] = (v.dependencies ?? []).map((d) => ({
    projectId: d.project_id ?? undefined,
    versionId: d.version_id ?? undefined,
    name: (d.project_id && depNames.get(d.project_id)) || (d.project_id ? `依赖项目 ${d.project_id}` : '未知依赖'),
    type: d.dependency_type,
    source: 'modrinth',
  }));
  return {
    id: v.id,
    name: v.name,
    versionNumber: v.version_number,
    gameVersions: v.game_versions ?? [],
    loaders: v.loaders ?? [],
    datePublished: v.date_published,
    downloads: v.downloads ?? 0,
    files,
    dependencies,
    versionType: v.version_type,
  };
}

/** Resolve names for dependency project ids in one batched request. */
async function dependencyNames(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))].slice(0, 80);
  if (unique.length === 0) return new Map();
  try {
    const params = new URLSearchParams({ ids: JSON.stringify(unique) });
    const projects = await fetchJson<{ id: string; title: string; slug: string }[]>(`${API}/projects?${params}`);
    return new Map(projects.map((p) => [p.id, p.title]));
  } catch {
    return new Map();
  }
}

export async function modrinthVersions(
  projectId: string,
  opts: { gameVersion?: string; loader?: string } = {},
): Promise<ContentVersion[]> {
  const params = new URLSearchParams();
  if (opts.gameVersion) params.set('game_versions', JSON.stringify([opts.gameVersion]));
  if (opts.loader) params.set('loaders', JSON.stringify([opts.loader.toLowerCase()]));
  const qs = params.toString();
  const list = await fetchJson<MrVersion[]>(`${API}/project/${encodeURIComponent(projectId)}/version${qs ? `?${qs}` : ''}`);
  const names = await dependencyNames(list.flatMap((v) => (v.dependencies ?? []).map((d) => d.project_id ?? '')).filter(Boolean));
  return list.map((v) => mapVersion(v, names)).sort((a, b) => (a.datePublished < b.datePublished ? 1 : -1));
}

export async function modrinthProject(idOrSlug: string): Promise<ContentProjectDetail> {
  const p = await fetchJson<MrProject>(`${API}/project/${encodeURIComponent(idOrSlug)}`);
  const versions = await modrinthVersions(p.id);
  const links: { label: string; url: string }[] = [];
  if (p.source_url) links.push({ label: '源码', url: p.source_url });
  if (p.issues_url) links.push({ label: '问题反馈', url: p.issues_url });
  if (p.wiki_url) links.push({ label: 'Wiki', url: p.wiki_url });
  if (p.discord_url) links.push({ label: 'Discord', url: p.discord_url });

  return {
    id: p.id,
    source: 'modrinth',
    type: modrinthType(p.project_type),
    slug: p.slug,
    title: p.title,
    description: p.description,
    author: versions.length ? 'Modrinth' : 'Modrinth',
    iconUrl: p.icon_url ?? undefined,
    downloads: p.downloads,
    follows: p.followers,
    categories: [...(p.categories ?? []), ...(p.additional_categories ?? [])],
    gameVersions: p.game_versions ?? [],
    loaders: p.loaders ?? [],
    updatedAt: p.updated,
    url: `https://modrinth.com/${p.project_type}/${p.slug}`,
    links,
    body: p.body || p.description,
    versions,
  };
}
