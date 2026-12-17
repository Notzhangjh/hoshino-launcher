/**
 * Version installation pipeline (vanilla + fabric/quilt/forge/neoforge).
 *
 * Everything is assembled in a temporary folder inside versions/ and only
 * moved to its final name when the whole install succeeded; a failure or a
 * cancellation removes the half-finished folder.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { InstallVersionRequest, LoaderType } from '../../shared/types.js';
import { ensureDir, gamePaths, getSettings, versionDir } from '../config.js';
import { downloadFile, runPool, type DownloadOptions } from '../http.js';
import { createTask, TaskCancelledError } from '../events.js';
import type { Task } from '../events.js';
import { getAssetIndex, getVersionEntry, getVersionJsonByUrl } from './mojang.js';
import { getLoaderProfile, isLoaderType, loaderLabel, resolveLoaderVersion } from './loaders.js';
import { extractNatives } from './natives.js';
import { mergeVersionJson, resolveLibraries, type ResolvedLibrary, type VersionJson } from './versionJson.js';
import { ensureJava } from './javaRuntime.js';
import { isSafeVersionId } from './versionStore.js';
import { matchFabricApi } from '../content/fabricApi.js';

const LIB_CONCURRENCY = 8;
const ASSET_CONCURRENCY = 16;

interface InstallOptions {
  gameVersion: string;
  loaderType: LoaderType;
  loaderVersion?: string;
  name: string;
  isolated: boolean;
  installFabricApi: boolean;
}

interface DownloadItem {
  url: string;
  dest: string;
  sha1?: string;
  size?: number;
  label: string;
  /** Alternate URL tried when the primary fails (mirror). */
  altUrl?: string;
}

function normalizeVersionName(input: string | undefined): string {
  const name = String(input ?? '').trim();
  if (!name) return '';
  if (!isSafeVersionId(name)) throw new Error('版本名包含非法字符（不能包含路径分隔符或 ..）');
  return name;
}

/**
 * Validate the request and start the install task.
 * Throws synchronously for invalid input so the route can answer 400.
 */
export function startInstall(req: InstallVersionRequest): { taskId: string; versionId: string } {
  const gameVersion = String(req?.gameVersion ?? '').trim();
  if (!gameVersion) throw new Error('缺少 gameVersion');
  if (!isSafeVersionId(gameVersion)) throw new Error('gameVersion 非法');

  const loader = req.loader;
  let loaderType: LoaderType = 'vanilla';
  let loaderVersion: string | undefined;
  if (loader) {
    if (!isLoaderType(loader.type)) throw new Error(`不支持的加载器类型: ${String(loader.type)}`);
    loaderType = loader.type;
    if (loaderType !== 'vanilla' && loader.version) loaderVersion = String(loader.version).trim() || undefined;
  }

  const customName = normalizeVersionName(req.name);
  const name = customName || (loaderType === 'vanilla' ? gameVersion : `${gameVersion}-${loaderLabel(loaderType)}`);
  const isolated = req.isolated ?? getSettings().versionIsolation;

  const title = loaderType === 'vanilla' ? `安装 Minecraft ${gameVersion}` : `安装 ${gameVersion} ${loaderLabel(loaderType)}`;
  const task = createTask('install', title);
  const installFabricApi =
    req.installFabricApi === true && (loaderType === 'fabric' || loaderType === 'quilt');
  const options: InstallOptions = { gameVersion, loaderType, loaderVersion, name, isolated, installFabricApi };

  void runInstall(task, options).catch((err: unknown) => {
    if (err instanceof TaskCancelledError) {
      if (task.info.state === 'running') task.cancel();
      return;
    }
    if (task.info.state === 'running') task.fail(err);
  });

  return { taskId: task.id, versionId: name };
}

/**
 * Install a version inside an existing task (used by modpack import, where the
 * version and the pack files share one progress bar).
 */
export async function installVersionForTask(task: Task, req: InstallVersionRequest): Promise<string> {
  const gameVersion = String(req?.gameVersion ?? '').trim();
  if (!gameVersion) throw new Error('整合包缺少 Minecraft 版本');
  if (!isSafeVersionId(gameVersion)) throw new Error('整合包里的游戏版本不合法');

  const loader = req.loader;
  let loaderType: LoaderType = 'vanilla';
  let loaderVersion: string | undefined;
  if (loader && loader.type !== 'vanilla') {
    if (!isLoaderType(loader.type)) throw new Error(`不支持的加载器类型: ${String(loader.type)}`);
    loaderType = loader.type;
    if (loader.version) loaderVersion = String(loader.version).trim() || undefined;
  }

  const customName = normalizeVersionName(req.name);
  const name = customName || (loaderType === 'vanilla' ? gameVersion : `${gameVersion}-${loaderLabel(loaderType)}`);
  const options: InstallOptions = {
    gameVersion,
    loaderType,
    loaderVersion,
    name,
    isolated: true,
    installFabricApi: false,
  };
  task.update({ title: `安装 ${name} 的游戏版本`, current: 0, total: 1, label: '准备游戏版本…' });
  await runInstall(task, options, false);
  return name;
}

function checkCancelled(task: Task) {
  task.checkCancelled();
}

async function downloadWithFallback(item: DownloadItem, task: Task) {
  checkCancelled(task);
  const opts: DownloadOptions = { sha1: item.sha1, size: item.size };
  try {
    await downloadFile(item.url, item.dest, opts);
  } catch (e) {
    if (!item.altUrl) throw e;
    checkCancelled(task);
    await downloadFile(item.altUrl, item.dest, { ...opts, force: true });
  }
}

async function runDownloads(task: Task, items: DownloadItem[], concurrency: number, labelPrefix: string) {
  if (!items.length) return;
  let done = 0;
  task.update({ current: 0, total: items.length, label: `${labelPrefix} 0/${items.length}` });
  await runPool(
    items,
    Math.min(concurrency, 16),
    async (item) => {
      await downloadWithFallback(item, task);
      done++;
      task.update({ current: done, total: items.length, label: `${labelPrefix} ${done}/${items.length}` });
    }
  );
  checkCancelled(task);
}

function libraryDownloadItems(resolved: ResolvedLibrary[], labelPrefix: string): DownloadItem[] {
  const items: DownloadItem[] = [];
  for (const entry of resolved) {
    for (const download of [entry.download, entry.nativeDownload]) {
      if (!download) continue;
      let altUrl: string | undefined;
      if (download.url.includes('maven.fabricmc.net') || download.url.includes('maven.quiltmc.org')) {
        altUrl = download.url.replace(/^https:\/\/maven\.(fabricmc|quiltmc)\.org/, 'https://bmclapi2.bangbang93.com/maven');
      }
      items.push({ ...download, label: `${labelPrefix} ${download.label}`, altUrl });
    }
  }
  return items;
}

/** Recursively list version folders (used to detect the folder a Forge installer created). */
function listVersionDirs(): Set<string> {
  try {
    return new Set(
      fs
        .readdirSync(gamePaths().versionsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
    );
  } catch {
    return new Set();
  }
}

function forgeInstallerUrls(type: LoaderType, mcVersion: string, loaderVersion: string): { primary: string; alternative: string } {
  const relative =
    type === 'neoforge'
      ? mcVersion === '1.20.1'
        ? `net/neoforged/forge/${mcVersion}-${loaderVersion}/forge-${mcVersion}-${loaderVersion}-installer.jar`
        : `net/neoforged/neoforge/${loaderVersion}/neoforge-${loaderVersion}-installer.jar`
      : `net/minecraftforge/forge/${mcVersion}-${loaderVersion}/forge-${mcVersion}-${loaderVersion}-installer.jar`;
  return {
    primary: `https://maven.minecraftforge.net/${relative}`,
    alternative: `https://bmclapi2.bangbang93.com/maven/${relative}`,
  };
}

interface ProcessResult {
  code: number | null;
  output: string;
}

function runProcess(java: string, args: string[], cwd: string, timeoutMs: number, onLine?: (line: string) => void): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(java, args, { cwd, windowsHide: true, env: { ...process.env } });
    let output = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error('安装器执行超时'));
    }, timeoutMs);
    const handle = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      output += text;
      for (const line of text.split(/\r?\n/)) {
        const clean = line.trim();
        if (clean) onLine?.(clean);
      }
    };
    child.stdout?.on('data', handle);
    child.stderr?.on('data', handle);
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

/**
 * The official Forge installer copies the vanilla client jar into
 * versions/<gameVersion>/ but does not write the matching version json, which
 * would leave a "broken" entry in the local version list. Repair it with the
 * vanilla json we already have so that the base profile stays launchable.
 * Returns true when a json was written.
 */
function ensureVanillaProfile(gameVersion: string, vanilla: VersionJson): boolean {
  const dir = versionDir(gameVersion);
  const jsonPath = path.join(dir, `${gameVersion}.json`);
  if (fs.existsSync(jsonPath) || !fs.existsSync(dir)) return false;
  ensureDir(dir);
  fs.writeFileSync(jsonPath, JSON.stringify({ ...vanilla, id: gameVersion }, null, 2), 'utf8');
  return true;
}

async function installForgeLike(
  task: Task,
  options: InstallOptions,
  vanilla: VersionJson,
  tempDir: string
): Promise<VersionJson> {
  if (!options.loaderVersion) throw new Error(`缺少 ${loaderLabel(options.loaderType)} 版本号`);
  const paths = gamePaths();
  ensureDir(paths.gameDir);

  // The official installer refuses to run without a launcher profile file.
  const profilesFile = path.join(paths.gameDir, 'launcher_profiles.json');
  if (!fs.existsSync(profilesFile)) {
    fs.writeFileSync(
      profilesFile,
      JSON.stringify(
        {
          profiles: {},
          selectedProfile: '',
          clientToken: '',
          authenticationDatabase: {},
          launcherVersion: { name: 'HoshinoLauncher', format: 21 },
        },
        null,
        2
      ),
      'utf8'
    );
  }

  const urls = forgeInstallerUrls(options.loaderType, options.gameVersion, options.loaderVersion);
  const installerPath = path.join(paths.cacheDir, 'installers', `${options.loaderType}-${options.gameVersion}-${options.loaderVersion}-installer.jar`);
  task.update({ current: 0, total: 1, label: `下载 ${loaderLabel(options.loaderType)} 安装器...` });
  await downloadWithFallback(
    { url: urls.primary, altUrl: urls.alternative, dest: installerPath, label: 'installer.jar' },
    task
  );
  task.update({ current: 1, total: 1, label: `${loaderLabel(options.loaderType)} 安装器已下载` });
  checkCancelled(task);

  const requiredMajor = Number(vanilla.javaVersion?.majorVersion ?? 8);
  task.log(`准备 Java ${requiredMajor} 运行时...`);
  const java = await ensureJava(Math.max(8, requiredMajor));
  task.log(`使用 Java ${java.version} 运行 ${loaderLabel(options.loaderType)} 安装器`);
  task.update({ current: 0, total: 1, label: `运行 ${loaderLabel(options.loaderType)} 安装器...` });

  const before = listVersionDirs();
  const startedAt = Date.now();
  const result = await runProcess(
    java.path,
    ['-Djava.awt.headless=true', '-jar', installerPath, '--installClient', paths.gameDir],
    paths.gameDir,
    15 * 60 * 1000,
    (line) => {
      if (/error|exception|failed/i.test(line)) task.log(line);
    }
  );
  checkCancelled(task);
  if (result.code !== 0) {
    const tail = result.output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-4)
      .join(' / ');
    throw new Error(
      `${loaderLabel(options.loaderType)} 安装器执行失败（退出码 ${result.code ?? '未知'}）${tail ? `：${tail}` : ''}。` +
        `该版本可能不受官方安装器支持，请尝试更换 ${loaderLabel(options.loaderType)} 版本。`
    );
  }

  // Locate the version folder the installer just produced.
  const expectedIds = [
    `${options.gameVersion}-${options.loaderType}-${options.loaderVersion}`,
    `${options.loaderType}-${options.loaderVersion}`,
    `${options.gameVersion}-neoforge-${options.loaderVersion}`,
  ];
  const after = listVersionDirs();
  const candidates: string[] = [];
  for (const id of expectedIds) if (after.has(id)) candidates.push(id);
  for (const id of after) {
    if (candidates.includes(id)) continue;
    if (!before.has(id)) candidates.push(id);
    else {
      try {
        const stat = fs.statSync(path.join(paths.versionsDir, id));
        if (stat.mtimeMs >= startedAt - 60_000) candidates.push(id);
      } catch {
        /* ignore */
      }
    }
  }

  let generated: VersionJson | null = null;
  let generatedId = '';
  let generatedDir = '';
  for (const id of candidates) {
    const dir = path.join(paths.versionsDir, id);
    let json: VersionJson | null = null;
    try {
      json = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8')) as VersionJson;
    } catch {
      continue;
    }
    if (!json || typeof json.mainClass !== 'string') continue;
    if (json.inheritsFrom && json.inheritsFrom !== options.gameVersion) continue;
    if (options.loaderType === 'neoforge' && !/neoforge|neoforged/i.test(`${json.mainClass} ${JSON.stringify(json.libraries ?? [])}`)) continue;
    if (options.loaderType === 'forge' && !/forge|cpw\.mods/i.test(`${json.mainClass} ${JSON.stringify(json.libraries ?? [])}`)) continue;
    generated = json;
    generatedId = id;
    generatedDir = dir;
    break;
  }
  if (!generated) {
    throw new Error(
      `${loaderLabel(options.loaderType)} 安装器已结束，但没有找到生成的版本 JSON。` +
        `请确认该版本可用，或在官方启动器安装一次后重试。`
    );
  }
  task.log(`安装器生成版本 ${generatedId}`);
  if (ensureVanillaProfile(options.gameVersion, vanilla)) {
    task.log(`已为 ${options.gameVersion} 补齐原版版本 JSON（安装器只写入了 jar）`);
  }
  task.update({ current: 1, total: 1, label: `${loaderLabel(options.loaderType)} 安装信息就绪` });

  // The generated folder is a by-product; remove it only when this task created it.
  if (!before.has(generatedId) && path.resolve(generatedDir) !== path.resolve(tempDir)) {
    try {
      fs.rmSync(generatedDir, { recursive: true, force: true });
    } catch {
      /* keep it if locked */
    }
  }
  return generated;
}

async function runInstall(task: Task, options: InstallOptions, finish = true): Promise<void> {
  const paths = gamePaths();
  ensureDir(paths.versionsDir);
  const tempDir = path.join(paths.versionsDir, `.installing-${task.id}`);
  fs.rmSync(tempDir, { recursive: true, force: true });
  ensureDir(tempDir);

  try {
    task.update({ current: 0, total: 1, label: '获取版本清单...' });
    const entry = await getVersionEntry(options.gameVersion);
    if (!entry) throw new Error(`未找到 Minecraft 版本 ${options.gameVersion}`);
    const vanilla = await getVersionJsonByUrl(entry.url);
    task.log(`已获取 Minecraft ${options.gameVersion} 版本信息`);
    task.update({ current: 1, total: 1, label: '版本信息已获取' });
    checkCancelled(task);

    let merged: VersionJson = vanilla;
    if (options.loaderType !== 'vanilla') {
      task.update({ current: 0, total: 1, label: `准备 ${loaderLabel(options.loaderType)}...` });
      if (options.loaderType === 'fabric' || options.loaderType === 'quilt') {
        if (!options.loaderVersion) options.loaderVersion = await resolveLoaderVersion(options.gameVersion, options.loaderType);
        const profile = await getLoaderProfile(options.loaderType, options.gameVersion, options.loaderVersion);
        merged = mergeVersionJson(profile, vanilla, options.name);
        task.log(`${loaderLabel(options.loaderType)} ${options.loaderVersion} 安装信息已获取`);
      } else {
        if (!options.loaderVersion) {
          options.loaderVersion = await resolveLoaderVersion(options.gameVersion, options.loaderType);
        }
        const generated = await installForgeLike(task, options, vanilla, tempDir);
        merged = mergeVersionJson(generated, vanilla, options.name);
      }
      task.update({ current: 1, total: 1, label: `${loaderLabel(options.loaderType)} 准备完成` });
      checkCancelled(task);
    }

    // Client jar.
    const client = vanilla.downloads?.client;
    if (!client?.url) throw new Error('该版本缺少客户端下载地址');
    const clientJar = path.join(tempDir, `${options.name}.jar`);
    task.update({ current: 0, total: 1, label: '下载客户端 jar...' });
    await downloadWithFallback(
      {
        url: client.url,
        altUrl: client.url.replace(/^https:\/\/piston-data\.mojang\.com/, 'https://bmclapi2.bangbang93.com'),
        dest: clientJar,
        sha1: client.sha1,
        size: client.size,
        label: 'client.jar',
      },
      task
    );
    task.update({ current: 1, total: 1, label: '客户端 jar 已下载' });

    // Libraries + natives (from the merged json, so loader libraries are included).
    const resolved = resolveLibraries(merged, paths.librariesDir);
    task.update({ current: 0, total: resolved.length, label: '下载依赖库...' });
    await runDownloads(task, libraryDownloadItems(resolved, '下载依赖库'), LIB_CONCURRENCY, '下载依赖库');

    // Logging config.
    const logging = merged.logging?.client;
    if (logging?.file) {
      const dest = path.join(paths.assetsDir, 'logging', logging.file.id);
      task.update({ current: 0, total: 1, label: '下载日志配置...' });
      await downloadWithFallback(
        {
          url: logging.file.url,
          dest,
          sha1: logging.file.sha1,
          size: logging.file.size,
          label: logging.file.id,
        },
        task
      );
      task.update({ current: 1, total: 1, label: '日志配置已下载' });
    }

    // Asset index + objects.
    const assetIndexInfo = merged.assetIndex;
    if (!assetIndexInfo?.id) throw new Error('该版本缺少资源索引信息');
    const assetIndex = await getAssetIndex(merged);
    const objects = Object.entries(assetIndex.objects ?? {});
    task.update({ current: 0, total: 1, label: '下载资源索引...' });
    const indexItem: DownloadItem = {
      url: assetIndexInfo.url ?? '',
      dest: path.join(paths.assetsDir, 'indexes', `${assetIndexInfo.id}.json`),
      sha1: assetIndexInfo.sha1,
      size: assetIndexInfo.size,
      label: `${assetIndexInfo.id}.json`,
    };
    if (indexItem.url) await downloadWithFallback(indexItem, task);
    task.update({ current: 1, total: 1, label: '资源索引已下载' });

    const seenHashes = new Set<string>();
    const assetItems: DownloadItem[] = [];
    for (const [name, object] of objects) {
      if (!object || typeof object.hash !== 'string' || seenHashes.has(object.hash)) continue;
      seenHashes.add(object.hash);
      const prefix = object.hash.slice(0, 2);
      assetItems.push({
        url: `https://resources.download.minecraft.net/${prefix}/${object.hash}`,
        altUrl: `https://bmclapi2.bangbang93.com/assets/${prefix}/${object.hash}`,
        dest: path.join(paths.assetsDir, 'objects', prefix, object.hash),
        sha1: object.hash,
        size: object.size,
        label: path.posix.basename(name),
      });
    }
    task.update({ current: 0, total: assetItems.length, label: `下载资源文件 0/${assetItems.length}` });
    let downloaded = 0;
    await runPool(
      assetItems,
      Math.min(ASSET_CONCURRENCY, 16),
      async (item) => {
        await downloadWithFallback(item, task);
        downloaded++;
        task.update({ current: downloaded, total: assetItems.length, label: `下载资源文件 ${downloaded}/${assetItems.length}` });
      }
    );
    checkCancelled(task);

    // Natives extraction.
    const nativeJars = resolved
      .filter((entry) => Boolean(entry.nativeJar))
      .map((entry) => ({ file: entry.nativeJar as string, exclude: entry.exclude }));
    if (nativeJars.length) {
      task.update({ current: 0, total: nativeJars.length, label: '解压 natives...' });
      extractNatives(nativeJars, path.join(tempDir, 'natives'), (done, total) => {
        task.update({ current: done, total, label: `解压 natives ${done}/${total}` });
      });
    }

    // Finish: write the self-contained version json and move the folder into place.
    const finalJson: VersionJson = {
      ...merged,
      id: options.name,
      _hoshino: {
        gameVersion: options.gameVersion,
        loader: options.loaderType,
        loaderVersion: options.loaderVersion,
        installedAt: new Date().toISOString(),
        isolated: options.isolated,
      },
    };
    if (options.loaderType === 'vanilla') delete finalJson.inheritsFrom;
    else finalJson.inheritsFrom = options.gameVersion;

    if (options.isolated) {
      for (const sub of ['mods', 'resourcepacks', 'shaderpacks']) ensureDir(path.join(tempDir, sub));
    }

    task.update({ current: 0, total: 1, label: '写入版本信息...' });
    fs.writeFileSync(path.join(tempDir, `${options.name}.json`), JSON.stringify(finalJson, null, 2), 'utf8');
    task.update({ current: 1, total: 1, label: '版本信息已写入' });

    const finalDir = versionDir(options.name);
    const resolvedFinal = path.resolve(finalDir);
    const versionsRoot = path.resolve(paths.versionsDir);
    if (!resolvedFinal.startsWith(versionsRoot + path.sep)) throw new Error('版本路径越界');
    if (fs.existsSync(finalDir)) {
      task.log(`已存在同名版本 ${options.name}，将覆盖`);
      fs.rmSync(finalDir, { recursive: true, force: true });
    }
    fs.renameSync(tempDir, finalDir);

    let fabricApi: { version?: string; file?: string; error?: string } | undefined;
    if (finish && options.installFabricApi) {
      task.update({ current: 0, total: 1, label: '匹配 Fabric API…' });
      try {
        const match = await matchFabricApi(options.gameVersion, options.loaderType);
        if (!match) throw new Error(`没有找到适配 Minecraft ${options.gameVersion} 的 Fabric API`);
        const modsDir = ensureDir(path.join(finalDir, 'mods'));
        const fileName = path.basename(match.file.name);
        if (!fileName || fileName === '.' || fileName === '..') throw new Error('Fabric API 文件名不合法');
        const destination = path.join(modsDir, fileName);
        task.log(`正在安装 Fabric API ${match.version.versionNumber}`);
        await downloadFile(match.file.url, destination, {
          sha1: match.file.sha1,
          size: match.file.size,
          timeoutMs: 10 * 60_000,
          retries: 2,
          onProgress: (received, total) => {
            task.update({
              current: received,
              total: total || match.file.size || 1,
              label: `下载 Fabric API ${match.version.versionNumber}`,
            });
          },
        });
        task.log(`Fabric API ${match.version.versionNumber} 已安装`);
        fabricApi = { version: match.version.versionNumber, file: fileName };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        task.log(`Fabric API 自动安装失败：${message}`);
        fabricApi = { error: message };
      }
    }

    task.update({ current: 1, total: 1, label: '安装完成' });
    task.log(`版本 ${options.name} 安装完成`);
    if (finish) {
      task.done({
        versionId: options.name,
        gameVersion: options.gameVersion,
        loader: options.loaderType,
        loaderVersion: options.loaderVersion,
        fabricApi,
      });
    } else {
      task.update({ current: 1, total: 1, label: '游戏版本已就绪' });
    }
  } catch (err) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}
