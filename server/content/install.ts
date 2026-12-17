/**
 * Content install pipeline: resolve a project version, download its files into
 * the instance directory, follow required dependencies and unpack modpacks.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import type {
  ContentProjectDetail,
  ContentSource,
  ContentType,
  ContentVersion,
  InstallContentRequest,
} from '../../shared/types.js';
import { getSettings, ensureDir, versionDir, versionJsonPath, instanceSubDir } from '../config.js';
import { downloadFile, fetchJson, sha1File } from '../http.js';
import type { Task } from '../events.js';
import { modrinthProject, modrinthVersions } from './modrinth.js';
import { cfDownloadHeaders, cfFileUrl, curseforgeProject, hasCurseForgeKey } from './curseforge.js';
import { resolveMcmodBridge } from './mcmod.js';
import { recordInstalled } from './localContent.js';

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

const DIR_BY_TYPE: Partial<Record<ContentType, string>> = {
  mod: 'mods',
  resourcepack: 'resourcepacks',
  shader: 'shaderpacks',
  datapack: 'datapacks',
};

export interface InstanceMeta {
  gameVersion?: string;
  loader?: string;
}

export interface InstallResult {
  installed: string[];
  skipped: string[];
  dependencies: number;
  target: string;
}

/** 版本 JSON 有时带 BOM（外部工具/手工编辑），直接 JSON.parse 会失败。 */
function readVersionJson(file: string): Record<string, unknown> {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function instanceExists(instanceId: string): boolean {
  return fs.existsSync(versionJsonPath(instanceId)) || fs.existsSync(versionDir(instanceId));
}

export function readInstanceMeta(instanceId: string): InstanceMeta {
  const json = readVersionJson(versionJsonPath(instanceId));
  const libraries = Array.isArray(json.libraries) ? json.libraries : [];
  const libNames = libraries
    .map((l) => (l && typeof l === 'object' ? String((l as { name?: unknown }).name ?? '') : ''))
    .join(' ');
  const marker = `${String(json.id ?? '')} ${String(json.inheritsFrom ?? '')} ${libNames}`.toLowerCase();

  let loader: string | undefined;
  if (marker.includes('neoforge')) loader = 'neoforge';
  else if (marker.includes('quilt')) loader = 'quilt';
  else if (marker.includes('fabric')) loader = 'fabric';
  else if (marker.includes('forge')) loader = 'forge';

  let gameVersion = typeof json.inheritsFrom === 'string' ? json.inheritsFrom : undefined;
  if (!gameVersion && typeof json.id === 'string') {
    const m = /(\d+\.\d+(?:\.\d+)?)/.exec(json.id);
    gameVersion = m?.[1];
  }
  return { gameVersion, loader };
}

function matchesVersion(version: ContentVersion, meta: InstanceMeta, type: ContentType): boolean {
  if (meta.gameVersion && version.gameVersions.length > 0 && !version.gameVersions.includes(meta.gameVersion)) {
    return false;
  }
  if (
    (type === 'mod' || type === 'modpack') &&
    meta.loader &&
    version.loaders.length > 0 &&
    !version.loaders.map((l) => l.toLowerCase()).includes(meta.loader)
  ) {
    return false;
  }
  return true;
}

function pickVersion(versions: ContentVersion[], meta: InstanceMeta, type: ContentType): ContentVersion {
  const sorted = [...versions].sort((a, b) => (a.datePublished < b.datePublished ? 1 : -1));
  const hit = sorted.find((v) => matchesVersion(v, meta, type));
  if (hit) return hit;
  const filter = [meta.gameVersion ? `游戏版本 ${meta.gameVersion}` : '', meta.loader ? `加载器 ${meta.loader}` : '']
    .filter(Boolean)
    .join('、');
  throw new Error(`没有找到与实例${filter ? `（${filter}）` : ''}兼容的版本，请手动选择其他版本。`);
}

function primaryFile(version: ContentVersion, type: ContentType): { name: string; url: string; size: number; sha1?: string } {
  const pattern =
    type === 'mod' ? /\.jar$/i : type === 'modpack' ? /\.(mrpack|zip)$/i : /\.zip$/i;
  const files = version.files.filter(
    (f) => pattern.test(f.name) && !/-(sources|javadoc|dev)\b/i.test(f.name),
  );
  const file = files[0] ?? version.files[0];
  if (!file) throw new Error(`版本「${version.name}」没有可下载的文件`);
  return file;
}

function safeChild(root: string, rel: string): string {
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error(`非法路径：${rel}`);
  }
  return full;
}

async function loadDetail(source: ContentSource, projectId: string, type: ContentType): Promise<ContentProjectDetail> {
  if (source === 'modrinth') return modrinthProject(projectId);
  if (source === 'curseforge') return curseforgeProject(projectId, type);
  throw new Error('不支持的下载源');
}

interface Job {
  source: ContentSource;
  projectId: string;
  title: string;
  version: ContentVersion;
  type: ContentType;
}

async function dependencyVersions(
  depSource: ContentSource,
  projectId: string,
  type: ContentType,
  meta: InstanceMeta,
): Promise<ContentVersion[]> {
  if (depSource === 'modrinth') {
    return modrinthVersions(projectId, { gameVersion: meta.gameVersion, loader: meta.loader });
  }
  if (depSource === 'curseforge') {
    if (!hasCurseForgeKey()) throw new Error('未配置 CurseForge API Key，无法解析该依赖');
    const detail = await curseforgeProject(projectId, type);
    return detail.versions;
  }
  throw new Error('不支持的依赖下载源');
}

async function resolveJobs(
  task: Task,
  rootSource: ContentSource,
  rootId: string,
  rootVersion: ContentVersion,
  rootType: ContentType,
  meta: InstanceMeta,
): Promise<Job[]> {
  const jobs: Job[] = [{ source: rootSource, projectId: rootId, title: '', version: rootVersion, type: rootType }];
  if (rootType !== 'mod') return jobs;

  const seen = new Set<string>([`${rootSource}:${rootId}`]);
  let frontier: Job[] = jobs.slice();
  for (let depth = 1; depth <= 3; depth++) {
    const next: Job[] = [];
    for (const job of frontier) {
      task.checkCancelled();
      const required = job.version.dependencies.filter((d) => d.type === 'required' && d.projectId);
      for (const dep of required) {
        const depSource = dep.source ?? job.source;
        const key = `${depSource}:${dep.projectId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        try {
          const versions = await dependencyVersions(depSource, dep.projectId!, 'mod', meta);
          const version = pickVersion(versions, meta, 'mod');
          next.push({ source: depSource, projectId: dep.projectId!, title: dep.name, version, type: 'mod' });
          task.log(`解析必需依赖：${dep.name} (${version.name})`);
        } catch (e) {
          task.log(`依赖 ${dep.name} 解析失败：${(e as Error).message}`);
        }
      }
    }
    if (next.length === 0) break;
    jobs.push(...next);
    frontier = next;
  }
  return jobs;
}

async function installOne(
  task: Task,
  instanceId: string,
  job: Job,
  index: number,
  total: number,
): Promise<{ name: string; skipped: boolean }> {
  task.checkCancelled();
  const file = primaryFile(job.version, job.type);
  const sub = DIR_BY_TYPE[job.type];
  if (!sub) throw new Error(`不支持把「${job.type}」安装到版本目录`);
  const dir = ensureDir(instanceSubDir(instanceId, sub));
  const name = path.basename(file.name);
  if (!name || name === '.' || name === '..') throw new Error(`文件名不合法：${file.name}`);
  const dest = safeChild(dir, name);
  const label = job.title ? `${job.title} · ${job.version.versionNumber}` : name;

  if (fs.existsSync(dest)) {
    if (!file.sha1) {
      task.log(`已存在同名文件，跳过：${name}`);
      task.update({ current: index + 1, total, label: `跳过 ${name}` });
      return { name, skipped: true };
    }
    const existing = await sha1File(dest).catch(() => '');
    if (existing === file.sha1) {
      task.log(`文件已安装且校验一致，跳过：${name}`);
      task.update({ current: index + 1, total, label: `跳过 ${name}` });
      return { name, skipped: true };
    }
    task.log(`已存在同名但内容不同的文件，跳过：${name}`);
    task.update({ current: index + 1, total, label: `跳过 ${name}` });
    return { name, skipped: true };
  }

  task.update({ current: index, total, label: `下载 ${label}` });
  try {
    await downloadFile(file.url, dest, {
      sha1: file.sha1,
      size: file.size || undefined,
      headers: job.source === 'curseforge' ? cfDownloadHeaders() : undefined,
      onProgress: (received, size) => {
        const percent = size > 0 ? Math.min(99, Math.floor((received / size) * 100)) : 0;
        task.update({ current: index, total, label: `下载 ${label} ${percent}%` });
      },
    });
  } catch (e) {
    await fsp.rm(dest, { force: true }).catch(() => undefined);
    throw new Error(`下载「${label}」失败：${(e as Error).message}`);
  }

  recordInstalled(instanceId, `${sub}/${name}`, {
    source: job.source,
    projectId: job.projectId,
    title: job.title || undefined,
    version: job.version.versionNumber,
    modrinthId: job.source === 'modrinth' ? job.projectId : undefined,
    sha1: file.sha1,
  });
  task.update({ current: index + 1, total, label: `已安装 ${name}` });
  return { name, skipped: false };
}

interface MrpackFile {
  path: string;
  hashes?: { sha1?: string; sha512?: string };
  env?: { client?: string; server?: string };
  downloads?: string[];
  fileSize?: number;
}

interface MrpackIndex {
  formatVersion: number;
  files?: MrpackFile[];
  dependencies?: Record<string, string>;
}

function extractOverrides(zip: ZipArchive, instanceRoot: string, prefix: string): number {
  let count = 0;
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.replace(/\\/g, '/');
    if (!name.startsWith(`${prefix}/`)) continue;
    const rel = name.slice(prefix.length + 1);
    if (!rel || rel.startsWith('.')) continue;
    const dest = safeChild(instanceRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.getData());
    count++;
  }
  return count;
}

export async function installMrpack(
  task: Task,
  instanceId: string,
  archive: string,
  zip: ZipArchive,
): Promise<number> {
  const entry = zip.getEntry('modrinth.index.json');
  if (!entry) return 0;
  let index: MrpackIndex;
  try {
    index = JSON.parse(entry.getData().toString('utf8')) as MrpackIndex;
  } catch {
    throw new Error('整合包内的 modrinth.index.json 解析失败');
  }
  const root = path.resolve(versionDir(instanceId));
  const files = (index.files ?? []).filter((f) => f.env?.client !== 'unsupported');
  const total = files.length + 1;
  task.update({ total, current: 1, label: '安装整合包文件…' });
  let installed = 0;
  for (let i = 0; i < files.length; i++) {
    task.checkCancelled();
    const f = files[i];
    if (!f.path || !f.downloads?.length) continue;
    const dest = safeChild(root, f.path);
    if (fs.existsSync(dest)) {
      task.update({ current: i + 2, total, label: `跳过 ${path.basename(f.path)}` });
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    await downloadFile(f.downloads[0], dest, {
      sha1: f.hashes?.sha1,
      size: f.fileSize,
      onProgress: (received, size) => {
        const percent = size > 0 ? Math.min(99, Math.floor((received / size) * 100)) : 0;
        task.update({ current: i + 1, total, label: `下载 ${path.basename(f.path)} ${percent}%` });
      },
    });
    recordInstalled(instanceId, f.path, { title: path.basename(f.path) });
    installed++;
    task.update({ current: i + 2, total, label: `已安装 ${path.basename(f.path)}` });
  }
  const overrides = extractOverrides(zip, root, 'overrides') + extractOverrides(zip, root, 'client-overrides');
  if (overrides) task.log(`已解压 ${overrides} 个整合包覆盖文件`);
  return installed;
}

interface CfManifest {
  files?: { projectID: number; fileID: number; required?: boolean }[];
}

async function cfFileInfo(projectId: number, fileId: number): Promise<{ name: string; url: string; sha1?: string }> {
  const headers = { 'x-api-key': getSettings().cfApiKey.trim(), Accept: 'application/json' };
  const res = await fetchJson<{
    data: { fileName: string; downloadUrl: string | null; hashes?: { value: string; algo: number }[] };
  }>(`https://api.curseforge.com/v1/mods/${projectId}/files/${fileId}`, { headers });
  const file = res.data;
  return {
    name: file.fileName,
    url: file.downloadUrl || cfFileUrl(fileId, file.fileName),
    sha1: file.hashes?.find((h) => h.algo === 1)?.value,
  };
}

export async function installCfPack(
  task: Task,
  instanceId: string,
  zip: ZipArchive,
): Promise<number> {
  const entry = zip.getEntry('manifest.json');
  if (!entry) throw new Error('无法识别的整合包格式（缺少 modrinth.index.json / manifest.json）');
  if (!hasCurseForgeKey()) {
    throw new Error('该 CurseForge 整合包需要 API Key 才能安装内容；整合包已下载到实例的 modpacks 目录。');
  }
  let manifest: CfManifest;
  try {
    manifest = JSON.parse(entry.getData().toString('utf8')) as CfManifest;
  } catch {
    throw new Error('整合包内的 manifest.json 解析失败');
  }
  const files = (manifest.files ?? []).filter((f) => f.required !== false);
  const total = files.length + 1;
  task.update({ total, current: 1, label: '安装 CurseForge 整合包…' });
  const root = path.resolve(versionDir(instanceId));
  let installed = 0;
  for (let i = 0; i < files.length; i++) {
    task.checkCancelled();
    try {
      const info = await cfFileInfo(files[i].projectID, files[i].fileID);
      const dest = safeChild(root, path.join('mods', path.basename(info.name)));
      if (!fs.existsSync(dest)) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        await downloadFile(info.url, dest, { sha1: info.sha1, headers: cfDownloadHeaders() });
        recordInstalled(instanceId, path.join('mods', path.basename(info.name)), {
          source: 'curseforge',
          projectId: String(files[i].projectID),
          title: path.basename(info.name),
        });
        installed++;
      }
    } catch (e) {
      task.log(`整合包文件 ${files[i].projectID}/${files[i].fileID} 安装失败：${(e as Error).message}`);
    }
    task.update({ current: i + 2, total, label: `整合包文件 ${i + 1}/${files.length}` });
  }
  const overrides = extractOverrides(zip, root, 'overrides');
  if (overrides) task.log(`已解压 ${overrides} 个整合包覆盖文件`);
  return installed;
}

async function installModpack(
  task: Task,
  instanceId: string,
  job: Job,
  meta: InstanceMeta,
): Promise<InstallResult> {
  void meta;
  const file = primaryFile(job.version, 'modpack');
  const name = path.basename(file.name);
  const dir = ensureDir(instanceSubDir(instanceId, 'modpacks'));
  const archive = safeChild(dir, name);
  task.update({ current: 0, total: 1, label: `下载整合包 ${name}` });
  if (!fs.existsSync(archive)) {
    await downloadFile(file.url, archive, {
      sha1: file.sha1,
      size: file.size || undefined,
      headers: job.source === 'curseforge' ? cfDownloadHeaders() : undefined,
      onProgress: (received, size) => {
        const percent = size > 0 ? Math.min(99, Math.floor((received / size) * 100)) : 0;
        task.update({ current: 0, total: 1, label: `下载整合包 ${percent}%` });
      },
    });
  }

  const zip = new AdmZip(archive);
  let installed = await installMrpack(task, instanceId, archive, zip);
  if (installed === 0) installed = await installCfPack(task, instanceId, zip);
  if (installed === 0) throw new Error('整合包内没有可安装的文件');
  return { installed: [`${installed} 个整合包文件`], skipped: [], dependencies: 0, target: instanceId };
}

export async function installContent(task: Task, req: InstallContentRequest): Promise<InstallResult> {
  task.update({ current: 0, total: 1, label: '解析项目信息…' });
  if (!instanceExists(req.instanceId)) {
    throw new Error(`实例 ${req.instanceId} 不存在，请先创建实例`);
  }
  ensureDir(versionDir(req.instanceId));

  let source = req.source;
  let projectId = req.projectId;
  if (source === 'mcmod') {
    const bridge = await resolveMcmodBridge(req.projectId);
    if (!bridge) {
      throw new Error('该 MC百科页面没有可用的 CurseForge / Modrinth 下载源，无法自动安装。');
    }
    task.log(`MC百科桥接到 ${bridge.source}：${bridge.slug}`);
    source = bridge.source;
    projectId = bridge.slug;
  }

  const detail = await loadDetail(source, projectId, req.type);
  const meta = readInstanceMeta(req.instanceId);
  if (meta.gameVersion) task.log(`实例游戏版本：${meta.gameVersion}${meta.loader ? ` / ${meta.loader}` : ''}`);

  let version: ContentVersion;
  if (req.versionId) {
    const found = detail.versions.find((v) => v.id === req.versionId);
    if (!found) throw new Error(`项目「${detail.title}」中找不到版本 ${req.versionId}`);
    version = found;
  } else {
    version = pickVersion(detail.versions, meta, req.type);
  }
  task.log(`安装 ${detail.title} ${version.versionNumber}`);

  if (req.type === 'modpack') {
    const result = await installModpack(task, req.instanceId, {
      source,
      projectId,
      title: detail.title,
      version,
      type: req.type,
    }, meta);
    task.log('整合包安装完成');
    return result;
  }

  if (detail.versions.length === 0) throw new Error(`项目「${detail.title}」没有可用版本`);

  const jobs = await resolveJobs(task, source, projectId, version, req.type, meta);
  jobs[0].title = detail.title;
  const total = jobs.length;
  const installed: string[] = [];
  const skipped: string[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const result = await installOne(task, req.instanceId, jobs[i], i, total);
    (result.skipped ? skipped : installed).push(result.name);
  }
  task.log(`安装完成：${installed.length} 个文件，跳过 ${skipped.length} 个`);
  return { installed, skipped, dependencies: jobs.length - 1, target: req.instanceId };
}
