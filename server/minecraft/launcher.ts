/**
 * Game process launcher: builds the JVM/game command line and spawns java.
 *
 * The game process writes straight into a log file (no pipe capture), so the
 * console never blocks on a full pipe and the launcher can exit independently.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { JavaInfo, LaunchedGame, LaunchProgress, LaunchStage, Settings } from '../../shared/types.js';
import { ensureDir, gamePaths, getSettings, versionDir, versionJarPath } from '../config.js';
import { type AuthSession } from './auth.js';
import { getLaunchAuth } from './microsoftAuth.js';
import { JavaMissingError } from './java.js';
import { ensureJava } from './javaRuntime.js';
import { extractNatives } from './natives.js';
import { checkGameFiles } from './fileCheck.js';
import { classpathLibraries, formatArguments, resolveLibraries, type VersionJson } from './versionJson.js';
import { markPlayed, resolveVersion } from './versionStore.js';

export interface LaunchOptions {
  versionId: string;
  playerName?: string;
  /** Launch as a specific stored account; omitted uses the active account. */
  accountId?: string;
  /** Build and log the command line without starting java (used for tests). */
  dryRun?: boolean;
  /** Called from the real launch steps; used by the task-backed launch screen. */
  onProgress?: (progress: LaunchProgress) => void;
}

const LAUNCHER_BRAND = 'HoshinoLauncher';

/** Split a user supplied JVM argument string, honouring double quotes. */
export function splitJvmArgs(input: string | string[] | undefined): string[] {
  if (!input) return [];
  if (Array.isArray(input)) return input.map((v) => String(v)).filter(Boolean);
  const text = String(input);
  const args: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && /\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) args.push(current);
  return args;
}

/** Check whether an argument already exists, comparing up to '=' for -D options. */
function argKey(arg: string): string {
  if (arg.startsWith('-Xmx') || arg.startsWith('-Xms')) return arg.slice(0, 4);
  const eq = arg.indexOf('=');
  return eq >= 0 ? arg.slice(0, eq) : arg;
}

function timestamp(): string {
  const d = new Date();
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function buildVariables(
  json: VersionJson,
  settings: Settings,
  auth: AuthSession,
  paths: ReturnType<typeof gamePaths>,
  nativesDir: string,
  gameDir: string
): Record<string, string> {
  const assetsIndex = json.assetIndex?.id ?? json.assets ?? 'legacy';
  return {
    auth_player_name: auth.name,
    version_name: json.id ?? '',
    game_directory: gameDir,
    assets_root: paths.assetsDir,
    game_assets: paths.assetsDir,
    assets_index_name: assetsIndex,
    auth_uuid: auth.uuid,
    auth_access_token: auth.accessToken,
    auth_session: `token:${auth.accessToken}:${auth.uuid}`,
    auth_client_id: auth.clientId,
    auth_xuid: auth.xuid,
    clientid: auth.clientId,
    user_type: auth.userType,
    version_type: json.type ?? 'release',
    natives_directory: nativesDir,
    launcher_name: LAUNCHER_BRAND,
    launcher_version: '1.0.0',
    classpath: '',
    library_directory: paths.librariesDir,
    resolution_width: '854',
    resolution_height: '480',
  };
}

function substitute(template: string, vars: Record<string, string>): string {
  return template.replace(/\$\{([^}]+)\}/g, (match, key: string) => (key in vars ? vars[key] : match));
}

/** Resolve the logging configuration argument of a version, if declared. */
function loggingArgument(json: VersionJson, paths: ReturnType<typeof gamePaths>): string | undefined {
  const logging = json.logging?.client;
  if (!logging?.argument || !logging.file?.id) return undefined;
  const file = path.join(paths.assetsDir, 'logging', logging.file.id);
  if (!fs.existsSync(file)) return undefined;
  return substitute(logging.argument, { path: file.replace(/\\/g, '/') });
}

function ensureNatives(
  json: VersionJson,
  id: string,
  paths: ReturnType<typeof gamePaths>,
  log: (line: string) => void
): { nativesDir: string; resolved: ReturnType<typeof resolveLibraries> } {
  const nativesDir = path.join(versionDir(id), 'natives');
  const resolved = resolveLibraries(json, paths.librariesDir);
  const nativeJars = resolved
    .filter((entry) => Boolean(entry.nativeJar))
    .map((entry) => ({ file: entry.nativeJar as string, exclude: entry.exclude }));
  const empty = !fs.existsSync(nativesDir) || fs.readdirSync(nativesDir).length === 0;
  if (empty && nativeJars.length) {
    ensureDir(nativesDir);
    try {
      extractNatives(nativeJars, nativesDir);
      log(`已补充解压 ${nativeJars.length} 个 natives 库到 ${nativesDir}`);
    } catch (err) {
      log(`解压 natives 失败，将使用现有目录：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { nativesDir, resolved };
}

function buildLaunchCommand(
  json: VersionJson,
  id: string,
  settings: Settings,
  auth: AuthSession,
  java: JavaInfo,
  paths: ReturnType<typeof gamePaths>,
  log: (line: string) => void
): { args: string[]; nativesDir: string; classpath: string; logFileArgs: string[] } {
  const gameDir = paths.gameDir;
  const { nativesDir, resolved } = ensureNatives(json, id, paths, log);

  // Classpath: version jar first, then all non-native libraries.
  const jar = versionJarPath(id);
  if (!fs.existsSync(jar)) {
    throw new Error(`客户端 jar 缺失（${jar}），请重新安装该版本`);
  }
  const libraries = classpathLibraries(resolved)
    .map((entry) => entry.classPath ?? entry.nativeJar)
    .filter((p): p is string => p !== null && !p.startsWith('${'));
  const classpath = [jar, ...libraries].join(path.delimiter);

  const vars = buildVariables(json, settings, auth, paths, nativesDir, gameDir);
  vars.classpath = classpath;

  const features = {
    is_demo_user: false,
    has_custom_resolution: false,
    has_quick_plays_support: false,
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: false,
    is_quick_play_realms: false,
  };

  let gameArgsRaw: string[] = [];
  if (Array.isArray(json.arguments?.game)) {
    gameArgsRaw = formatArguments(json.arguments?.game, features);
  } else if (typeof json.minecraftArguments === 'string') {
    gameArgsRaw = json.minecraftArguments.split(/\s+/).filter(Boolean);
  }
  const gameArgs = gameArgsRaw.map((arg) => substitute(arg, vars));

  const versionJvm = substituteAll(formatArguments(json.arguments?.jvm, features), vars);

  const memory = Math.max(512, Number(settings.memoryMB) || 4096);
  const jvm: string[] = [`-Xmx${memory}M`, '-Xms512M', '-Dfile.encoding=UTF-8', `-Dminecraft.launcher.brand=${LAUNCHER_BRAND}`, '-Dminecraft.launcher.version=1.0.0'];

  const userJvm = splitJvmArgs(settings.jvmArgs);
  const seen = new Set(jvm.map(argKey));
  for (const arg of [...userJvm, ...versionJvm]) {
    const key = argKey(arg);
    if (key === '-cp' || key === '-classpath') continue;
    if (key === '-Djava.library.path') continue;
    if (arg === classpath) continue; // the value following a dropped -cp
    if (seen.has(key)) continue;
    seen.add(key);
    jvm.push(arg);
  }

  const logArg = loggingArgument(json, paths);
  if (logArg) {
    const key = argKey(logArg);
    if (!seen.has(key)) jvm.push(logArg);
  }

  jvm.push(`-Djava.library.path=${nativesDir}`, '-cp', classpath, json.mainClass ?? 'net.minecraft.client.main.Main', ...gameArgs);

  return { args: jvm, nativesDir, classpath, logFileArgs: jvm };
}

function substituteAll(args: string[], vars: Record<string, string>): string[] {
  return args.map((arg) => substitute(arg, vars));
}

function buildLogPath(id: string): string {
  const paths = gamePaths();
  ensureDir(paths.logsDir);
  const safeId = id.replace(/[^A-Za-z0-9_.-]/g, '_');
  return path.join(paths.logsDir, `${safeId}-${timestamp()}.log`);
}

export class LaunchError extends Error {}

/**
 * Build the command line and (unless dryRun) spawn the game process.
 */
export async function launchGame(options: LaunchOptions): Promise<LaunchedGame> {
  const versionId = String(options.versionId ?? '').trim();
  if (!versionId) throw new LaunchError('缺少 versionId');

  const report = (percent: number, stage: LaunchStage, label: string, detail?: string) => {
    try {
      options.onProgress?.({ percent: Math.max(0, Math.min(100, percent)), stage, label, detail });
    } catch {
      /* progress reporting must never break the launch */
    }
  };
  const mb = (bytes: number | undefined): string =>
    bytes && Number.isFinite(bytes) ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : '';

  report(2, 'prepare', `正在读取 ${versionId} 的版本信息`);
  const settings = getSettings();
  const playerName = String(options.playerName ?? '').trim() || settings.playerName;
  report(6, 'prepare', '已读取启动设置', `内存 ${Math.max(512, Number(settings.memoryMB) || 4096)} MB`);
  const resolvedVersion = resolveVersion(versionId);
  if (!resolvedVersion) throw new LaunchError(`版本 ${versionId} 未安装或版本文件缺失`);
  const { json } = resolvedVersion;
  const auth = await getLaunchAuth(playerName, options.accountId);
  report(
    12,
    'auth',
    `登录状态正常：${auth.name}`,
    auth.userType === 'msa' ? '微软正版账户' : '离线账户'
  );
  if (!json.mainClass) throw new LaunchError(`版本 ${versionId} 的版本文件不完整（缺少 mainClass），请重新安装`);

  const requiredJava = Number(json.javaVersion?.majorVersion ?? 8);
  let java: JavaInfo;
  try {
    report(20, 'java', `正在准备 Java ${requiredJava} 运行时`);
    java = await ensureJava(requiredJava, (progress) => {
      const percent = 20 + (Math.max(0, Math.min(100, progress.percent)) / 100) * 38;
      let detail: string | undefined = progress.label;
      if (progress.phase === 'download' && progress.total) {
        detail = `${progress.label} · ${mb(progress.received)} / ${mb(progress.total)}`;
      } else if (progress.phase === 'ready') {
        detail = `${progress.label} · ${progress.percent}%`;
      }
      report(percent, 'java', progress.label, detail);
    });
  } catch (err) {
    const detail = err instanceof JavaMissingError ? err.message : err instanceof Error ? err.message : String(err);
    throw new LaunchError(`版本 ${versionId} 需要 Java ${requiredJava}，自动安装失败：${detail}`);
  }
  report(58, 'java', `Java ${java.major} 已就绪`, java.path);
  const paths = gamePaths();
  ensureDir(paths.gameDir);

  const logFile = buildLogPath(versionId);
  const logFd = fs.openSync(logFile, 'a');
  const parts: string[] = [];
  const log = (line: string) => {
    parts.push(line);
    try {
      fs.writeSync(logFd, `${line}\n`);
    } catch {
      /* ignore */
    }
  };

  let args: string[] = [];
  try {
    if (!options.dryRun && settings.autoRepairFiles !== false) {
      report(62, 'files', '正在检查游戏文件', '和 PCL2 一样，启动前自动补全缺失文件');
      try {
        const result = await checkGameFiles(versionId, {
          full: false,
          onProgress: (progress) => {
            const percent = 62 + (Math.max(0, Math.min(100, progress.percent)) / 100) * 20;
            report(percent, 'files', progress.label, progress.detail);
          },
        });
        if (result.downloaded > 0) {
          log(`[Hoshino Launcher] 启动前补全了 ${result.downloaded} 个缺失文件`);
          report(82, 'files', `已补全 ${result.downloaded} 个游戏文件`, '正在整理运行环境');
        } else {
          report(82, 'files', '游戏文件完整', `已检查 ${result.checked} 个文件`);
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new LaunchError(`游戏文件补全失败：${detail}`);
      }
    } else {
      report(62, 'files', '正在整理运行环境', '检查 natives、依赖库与游戏目录');
    }
    const built = buildLaunchCommand(json, versionId, settings, auth, java, paths, log);
    args = built.args;
    // built.logFileArgs mirrors args; kept for readability of the log header.
    void built.logFileArgs;
    report(82, 'process', '启动参数已生成', 'JVM 参数与游戏参数已就绪');

    log(`[Hoshino Launcher] ${new Date().toISOString()} 启动 ${versionId}`);
    log(`[Hoshino Launcher] 玩家：${auth.name}（${auth.uuid}）`);
    log(`[Hoshino Launcher] Java：${java.path}（${java.version}，major ${java.major}）`);
    log(`[Hoshino Launcher] 内存：${Math.max(512, Number(settings.memoryMB) || 4096)} MB`);
    log(`[Hoshino Launcher] 工作目录：${paths.gameDir}`);
    log(`[Hoshino Launcher] 命令：${java.path} ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);

    const dryRun = options.dryRun ?? false;
    if (dryRun) {
      log('[Hoshino Launcher] dry-run：仅生成启动参数，未实际启动 Java 进程');
      markPlayed(versionId);
      report(100, 'done', '启动参数已生成', 'dry-run 模式，未启动游戏');
      return { pid: 0, versionId, logFile, startedAt: new Date().toISOString() };
    }

    report(88, 'process', '正在启动游戏进程', `Java ${java.major} · ${path.basename(java.path)}`);
    const child = spawn(java.path, args, {
      cwd: paths.gameDir,
      stdio: ['ignore', logFd, logFd],
      detached: true,
      windowsHide: true,
    });
    const pid = child.pid ?? 0;
    if (!pid) {
      throw new LaunchError('未能启动 Java 进程');
    }
    // Wait for the OS to confirm the process is alive before reporting success.
    // The timeout is a fallback for platforms that never emit 'spawn'.
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => finish(), 1500);
      child.once('spawn', () => finish());
      child.once('error', (err) => finish(err));
    });
    child.on('error', (err) => {
      try {
        fs.appendFileSync(logFile, `[Hoshino Launcher] 进程错误：${err.message}\n`);
      } catch {
        /* ignore */
      }
    });
    child.on('exit', (code, signal) => {
      try {
        fs.appendFileSync(logFile, `[Hoshino Launcher] 游戏进程退出 code=${code ?? 'null'} signal=${signal ?? 'null'}\n`);
      } catch {
        /* ignore */
      }
    });
    child.unref();
    log(`[Hoshino Launcher] 已启动，pid=${pid}`);
    report(96, 'window', '游戏进程已启动', `pid ${pid} · 窗口稍后出现`);
    markPlayed(versionId);
    // Give the renderer a moment to create its window so the launch screen's
    // final "窗口" stage is visible instead of flashing past in one tick.
    await new Promise((resolve) => setTimeout(resolve, 700));
    report(100, 'done', '游戏已启动', `pid ${pid}`);
    return { pid, versionId, logFile, startedAt: new Date().toISOString() };
  } finally {
    try {
      fs.closeSync(logFd);
    } catch {
      /* ignore */
    }
    void parts;
  }
}
