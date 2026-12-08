/**
 * 本地整合包导入：识别 Modrinth (.mrpack) / CurseForge (manifest.json) 格式，
 * 自动补齐对应的 Minecraft + 加载器版本，再把整合包内容装进新实例。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { LoaderType } from '../../shared/types.js';
import { ensureDir, getSettings, instanceSubDir, readJson, versionDir, versionJsonPath } from '../config.js';
import { createTask, type Task, TaskCancelledError } from '../events.js';
import { installVersionForTask } from '../minecraft/installer.js';
import { isSafeVersionId } from '../minecraft/versionStore.js';
import { installCfPack, installMrpack } from './install.js';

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

interface PackInfo {
  source: 'modrinth' | 'curseforge';
  name: string;
  version?: string;
  gameVersion: string;
  loader: { type: LoaderType; version?: string };
}

export interface ModpackImportResult {
  instanceId: string;
  name: string;
  source: 'modrinth' | 'curseforge';
  files: number;
}

function sanitizeName(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  const name = cleaned || fallback;
  if (!isSafeVersionId(name)) throw new Error('整合包名称包含非法字符');
  return name;
}

function uniqueInstanceName(base: string): string {
  let name = base;
  for (let i = 2; i < 200; i++) {
    if (!fs.existsSync(versionDir(name)) && !fs.existsSync(versionJsonPath(name))) return name;
    name = `${base}-${i}`;
  }
  throw new Error(`同名整合包实例太多了：${base}`);
}

function readPackInfo(archive: string, fileName: string, zip: ZipArchive): PackInfo {
  const entries = zip.getEntries();
  if (entries.length > 40_000) throw new Error('整合包文件数量异常，已停止导入');
  const mrEntry = zip.getEntry('modrinth.index.json');
  if (mrEntry) {
    let index: { name?: string; versionId?: string; dependencies?: Record<string, string> };
    try {
      index = JSON.parse(mrEntry.getData().toString('utf8')) as typeof index;
    } catch {
      throw new Error('modrinth.index.json 解析失败，文件可能已损坏');
    }
    const deps = index.dependencies || {};
    const gameVersion = deps.minecraft;
    if (!gameVersion) throw new Error('Modrinth 整合包没有声明 Minecraft 版本');
    let loader: PackInfo['loader'] = { type: 'vanilla' };
    if (deps['fabric-loader']) loader = { type: 'fabric', version: deps['fabric-loader'] };
    else if (deps['quilt-loader']) loader = { type: 'quilt', version: deps['quilt-loader'] };
    else if (deps.neoforge) loader = { type: 'neoforge', version: deps.neoforge };
    else if (deps.forge) loader = { type: 'forge', version: deps.forge };
    return {
      source: 'modrinth',
      name: sanitizeName(index.name || path.basename(fileName, path.extname(fileName)), '整合包'),
      version: index.versionId,
      gameVersion,
      loader,
    };
  }

  const cfEntry = zip.getEntry('manifest.json');
  if (cfEntry) {
    let manifest: {
      name?: string;
      version?: string;
      minecraft?: { version?: string; modLoaders?: { id?: string; primary?: boolean }[] };
    };
    try {
      manifest = JSON.parse(cfEntry.getData().toString('utf8')) as typeof manifest;
    } catch {
      throw new Error('manifest.json 解析失败，文件可能已损坏');
    }
    const gameVersion = manifest.minecraft?.version;
    if (!gameVersion) throw new Error('CurseForge 整合包没有声明 Minecraft 版本');
    const loaders = manifest.minecraft?.modLoaders || [];
    const chosen = loaders.find((l) => l.primary) || loaders[0];
    let loader: PackInfo['loader'] = { type: 'vanilla' };
    if (chosen?.id) {
      const m = /^(forge|fabric|neoforge|quilt)-(.+)$/i.exec(chosen.id);
      if (m) loader = { type: m[1].toLowerCase() as LoaderType, version: m[2] };
    }
    return {
      source: 'curseforge',
      name: sanitizeName(manifest.name || path.basename(fileName, path.extname(fileName)), '整合包'),
      version: manifest.version,
      gameVersion,
      loader,
    };
  }

  throw new Error('无法识别整合包格式：需要 modrinth.index.json 或 manifest.json');
}

function markInstance(instanceId: string, info: PackInfo) {
  try {
    const file = versionJsonPath(instanceId);
    const json = readJson<Record<string, unknown>>(file, {});
    json._hoshino = {
      ...((json._hoshino as Record<string, unknown> | undefined) ?? {}),
      modpack: {
        name: info.name,
        version: info.version,
        source: info.source,
        importedAt: new Date().toISOString(),
      },
    };
    fs.writeFileSync(file, JSON.stringify(json, null, 2), 'utf8');
  } catch {
    /* 版本 JSON 不可写时不影响启动 */
  }
}

export async function runModpackImport(task: Task, archive: string, fileName: string): Promise<ModpackImportResult> {
  const zip = new AdmZip(archive);
  const info = readPackInfo(archive, fileName, zip);
  task.log(`识别为 ${info.source === 'modrinth' ? 'Modrinth' : 'CurseForge'} 整合包：${info.name}${info.version ? ` ${info.version}` : ''}`);
  task.log(`Minecraft ${info.gameVersion} · 加载器 ${info.loader.type}${info.loader.version ? ` ${info.loader.version}` : ''}`);

  const instanceId = uniqueInstanceName(info.name);
  await installVersionForTask(task, {
    gameVersion: info.gameVersion,
    loader: info.loader.type === 'vanilla' ? undefined : info.loader,
    name: instanceId,
    isolated: true,
  });
  task.checkCancelled();

  // 把整合包本体留一份在实例里，方便之后查看/重装。
  const packDir = ensureDir(instanceSubDir(instanceId, 'modpacks'));
  const safeFileName = path.basename(fileName).replace(/[\\/:*?"<>|]/g, '_');
  const kept = path.join(packDir, safeFileName);
  if (path.resolve(kept) !== path.resolve(archive)) fs.copyFileSync(archive, kept);

  task.update({ current: 0, total: 1, label: '安装整合包内容…' });
  const files =
    info.source === 'modrinth'
      ? await installMrpack(task, instanceId, archive, zip)
      : await installCfPack(task, instanceId, zip);
  markInstance(instanceId, info);

  if (files === 0 && info.source === 'curseforge' && !getSettings().cfApiKey.trim()) {
    throw new Error('这个 CurseForge 整合包需要 API Key 才能安装模组；请先在设置里填写 CurseForge API Key，或使用 Modrinth 整合包。');
  }
  task.log(`整合包导入完成：${instanceId}（${files} 个内容文件）`);
  return { instanceId, name: info.name, source: info.source, files };
}

/** 创建任务并后台导入；调用前 archive 已经落盘。 */
export function startModpackImport(archive: string, fileName: string): { taskId: string } {
  if (!/\.(mrpack|zip)$/i.test(fileName)) throw new Error('只支持 .mrpack 或 .zip 整合包');
  if (!fs.existsSync(archive)) throw new Error('整合包文件不存在');
  const task = createTask('modpack', `导入整合包 ${path.basename(fileName)}`);
  void runModpackImport(task, archive, fileName)
    .then((result) => task.done(result))
    .catch((err: unknown) => {
      if (err instanceof TaskCancelledError) {
        if (task.info.state === 'running') task.cancel();
        return;
      }
      if (task.info.state === 'running') task.fail(err);
    });
  return { taskId: task.id };
}
