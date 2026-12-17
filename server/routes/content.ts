import { Router, raw } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ContentSearchQuery, ContentSearchResult, ContentSource, ContentType, InstallContentRequest } from '../../shared/types.js';
import { DATA_DIR, ensureDir, versionJsonPath } from '../config.js';
import { TaskCancelledError, createTask } from '../events.js';
import { modrinthProject, modrinthSearch } from '../content/modrinth.js';
import { curseforgeProject, curseforgeSearch, testCurseForgeKey } from '../content/curseforge.js';
import { mcmodProject, mcmodSearch } from '../content/mcmod.js';
import { matchFabricApi } from '../content/fabricApi.js';
import { installContent } from '../content/install.js';
import { startModpackImport } from '../content/modpackImport.js';

/**
 * Content (mods / resource packs / shaders / modpacks) routes. OWNED BY backend-content.
 *
 * GET  /content/search      -> ContentSearchResult   (query: ContentSearchQuery)
 * GET  /content/project     -> ContentProjectDetail  (query: source,id,type)
 * POST /content/install     -> { taskId }            (body: InstallContentRequest)
 */
export const contentRouter = Router();

const SOURCES: ContentSource[] = ['modrinth', 'curseforge', 'mcmod'];
const TYPES: ContentType[] = ['mod', 'resourcepack', 'shader', 'modpack', 'datapack', 'world'];
const SORTS = ['relevance', 'downloads', 'updated', 'newest'] as const;

class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function one(value: unknown): string {
  return typeof value === 'string' ? value : Array.isArray(value) && typeof value[0] === 'string' ? value[0] : '';
}

function num(value: unknown, fallback: number): number {
  const n = Number.parseInt(one(value), 10);
  return Number.isFinite(n) ? n : fallback;
}

function parseSource(value: unknown): ContentSource {
  const source = one(value) as ContentSource;
  if (!SOURCES.includes(source)) {
    throw new ApiError(400, 'source 必须是 modrinth、curseforge 或 mcmod', 'INVALID_SOURCE');
  }
  return source;
}

function parseType(value: unknown): ContentType {
  const type = (one(value) || 'mod') as ContentType;
  if (!TYPES.includes(type)) {
    throw new ApiError(400, `不支持的内容类型：${type}`, 'INVALID_TYPE');
  }
  return type;
}

function parseSort(value: unknown): ContentSearchQuery['sort'] {
  const sort = one(value) as (typeof SORTS)[number];
  return SORTS.includes(sort) ? sort : 'relevance';
}

function fail(res: any, e: unknown) {
  if (e instanceof ApiError) return res.status(e.status).json({ error: e.message, code: e.code });
  const message = e instanceof Error ? e.message : String(e);
  const status = /找不到|不存在|HTTP 404/.test(message) ? 404 : 502;
  return res.status(status).json({ error: message, code: status === 404 ? 'NOT_FOUND' : 'UPSTREAM_ERROR' });
}

async function searchContent(query: ContentSearchQuery): Promise<ContentSearchResult> {
  if (query.source === 'modrinth') return modrinthSearch(query);
  if (query.source === 'curseforge') return curseforgeSearch(query);
  return mcmodSearch(query);
}

async function projectDetail(
  source: ContentSource,
  id: string,
  filters?: { gameVersion?: string; loader?: string },
): Promise<unknown> {
  if (source === 'modrinth') return modrinthProject(id);
  if (source === 'curseforge') return curseforgeProject(id, undefined, filters);
  return mcmodProject(id, filters);
}

contentRouter.get('/content/search', async (req, res) => {
  let source: ContentSource = 'modrinth';
  try {
    source = parseSource(req.query.source);
    const query: ContentSearchQuery = {
      source,
      type: parseType(req.query.type),
      query: one(req.query.query) || one(req.query.q),
      gameVersion: one(req.query.gameVersion) || undefined,
      loader: one(req.query.loader) || undefined,
      offset: Math.max(num(req.query.offset, 0), 0),
      limit: Math.min(Math.max(num(req.query.limit, 20), 1), 50),
      sort: parseSort(req.query.sort),
      category: one(req.query.category) || undefined,
    };
    const result = await searchContent(query);
    res.json(result);
  } catch (e) {
    if (e instanceof ApiError) return fail(res, e);
    // Search failures stay HTTP 200 so the UI can render the message next to an empty list.
    res.json({ hits: [], offset: 0, limit: 20, total: 0, source, error: e instanceof Error ? e.message : String(e) });
  }
});

contentRouter.post('/content/curseforge/test', async (req, res) => {
  const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined;
  res.json(await testCurseForgeKey(apiKey));
});

contentRouter.get('/content/fabric-api', async (req, res) => {
  try {
    const gameVersion = one(req.query.gameVersion).trim();
    if (!gameVersion) throw new ApiError(400, '缺少 gameVersion', 'MISSING_VERSION');
    const loader = one(req.query.loader) || 'fabric';
    const match = await matchFabricApi(gameVersion, loader);
    if (!match) {
      res.json({ found: false, gameVersion });
      return;
    }
    res.json({
      found: true,
      gameVersion,
      versionId: match.version.id,
      versionNumber: match.version.versionNumber,
      name: match.version.name,
      versionType: match.version.versionType || '',
      datePublished: match.version.datePublished,
      fileName: match.file.name,
      url: match.file.url,
      size: match.file.size,
      sha1: match.file.sha1,
    });
  } catch (e) {
    fail(res, e);
  }
});

contentRouter.get('/content/project', async (req, res) => {
  try {
    const source = parseSource(req.query.source);
    const id = one(req.query.id).trim();
    if (!id) throw new ApiError(400, '缺少项目 id', 'MISSING_ID');
    const detail = await projectDetail(source, id, {
      gameVersion: one(req.query.gameVersion) || undefined,
      loader: one(req.query.loader) || undefined,
    });
    res.json(detail);
  } catch (e) {
    fail(res, e);
  }
});

contentRouter.post('/content/import', raw({ type: 'application/octet-stream', limit: '768mb' }), (req, res) => {
  try {
    const rawName = one(req.query.name).trim();
    const fileName = path.basename(rawName.replace(/\\/g, '/')).replace(/[\\/:*?"<>|]/g, '_');
    if (!fileName || !/\.(mrpack|zip)$/i.test(fileName)) {
      throw new ApiError(400, '只支持 .mrpack 或 .zip 整合包', 'INVALID_PACK');
    }
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw new ApiError(400, '没有收到整合包文件', 'EMPTY_PACK');
    }
    if (body.length < 4 || body[0] !== 0x50 || body[1] !== 0x4b) {
      throw new ApiError(400, '文件不是有效的 zip / mrpack 压缩包', 'NOT_A_ZIP');
    }
    const cacheDir = ensureDir(path.join(DATA_DIR, 'cache', 'modpacks'));
    const archive = path.join(cacheDir, `${randomUUID()}-${fileName}`);
    fs.writeFileSync(archive, body);
    const { taskId } = startModpackImport(archive, fileName);
    res.json({ taskId, fileName });
  } catch (e) {
    fail(res, e);
  }
});

contentRouter.post('/content/install', (req, res) => {
  try {
    const body = (req.body ?? {}) as Partial<InstallContentRequest>;
    const source = parseSource(body.source);
    const type = parseType(body.type);
    const projectId = String(body.projectId ?? '').trim();
    const instanceId = String(body.instanceId ?? '').trim();
    if (!projectId) throw new ApiError(400, '缺少 projectId', 'MISSING_PROJECT');
    if (!instanceId) throw new ApiError(400, '缺少 instanceId', 'MISSING_INSTANCE');
    if (/[\\/:*?"<>|]/.test(instanceId) || instanceId.includes('..')) {
      throw new ApiError(400, '实例名包含非法字符', 'INVALID_INSTANCE');
    }
    if (!fs.existsSync(versionJsonPath(instanceId))) {
      throw new ApiError(404, `实例 ${instanceId} 不存在，请先安装该游戏版本`, 'INSTANCE_NOT_FOUND');
    }

    const request: InstallContentRequest = {
      source,
      type,
      projectId,
      instanceId,
      versionId: body.versionId ? String(body.versionId) : undefined,
    };
    const task = createTask('download', `安装 ${projectId}`);
    task.log(`开始安装：${source}/${projectId} → ${instanceId}`);
    void installContent(task, request)
      .then((result) => task.done(result))
      .catch((e) => {
        if (e instanceof TaskCancelledError || task.cancelled) task.cancel();
        else task.fail(e);
      });
    res.json({ taskId: task.id });
  } catch (e) {
    fail(res, e);
  }
});
