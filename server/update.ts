/**
 * Launcher self-update.
 *
 * Settings.updateFeed accepts:
 *   - "owner/repo" or "https://github.com/owner/repo"
 *   - an HTTPS URL returning { version, url | downloadUrl, notes?, publishedAt? }
 *
 * The downloaded package is kept next to the launcher (preferably
 * <installDir>/updates), not in the user-data folder. Installing a ZIP starts
 * a small PowerShell helper (launched through Win32_Process.Create so it
 * survives our job object) that waits for this process to exit, extracts the
 * archive over the launcher folder and starts it again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import AdmZip from 'adm-zip';
import type { UpdateInfo, UpdateInstallMode, UpdateInstallResult } from '../shared/types.js';
import { DATA_DIR, ensureDir } from './config.js';
import { createTask } from './events.js';
import { downloadFile } from './http.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const UPDATE_MODES: UpdateInstallMode[] = ['zip', 'portable', 'dev', 'installed'];

export function currentVersion(): string {
  if (process.env.HOSHINO_VERSION) return process.env.HOSHINO_VERSION.trim();
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as { version?: string };
    return String(pkg.version || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

function parseVersion(input: string): number[] {
  return String(input)
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => Number.parseInt(part, 10))
    .map((n) => (Number.isFinite(n) ? n : 0));
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function githubRepo(feed: string): string | null {
  const trimmed = feed.trim().replace(/\/+$/, '');
  const short = /^([\w.-]+)\/([\w.-]+)$/.exec(trimmed);
  if (short) return `${short[1]}/${short[2]}`;
  const url = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:\/.*)?$/i.exec(trimmed);
  if (url) return `${url[1]}/${url[2]}`;
  return null;
}

async function fetchJson(url: string): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json, application/json',
        'User-Agent': 'HoshinoLauncher',
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`更新接口返回 HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new Error('检查更新超时，请稍后重试');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function isWritableDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.hoshino-write-${process.pid}.tmp`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/** The folder that contains the launcher executable (not the user-data folder). */
export function installDir(): string {
  const explicit = process.env.HOSHINO_INSTALL_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR?.trim();
  if (portableDir) return path.resolve(portableDir);
  if (process.versions.electron) return path.dirname(process.execPath);
  return projectRoot;
}

/**
 * Detect how this copy was deployed. A writable folder next to the exe is a
 * ZIP/folder install; a read-only Program Files folder cannot self-update
 * without elevation.
 */
export function updateMode(): UpdateInstallMode {
  const override = process.env.HOSHINO_UPDATE_MODE?.trim().toLowerCase();
  if (override && UPDATE_MODES.includes(override as UpdateInstallMode)) {
    return override as UpdateInstallMode;
  }
  if (process.env.PORTABLE_EXECUTABLE_FILE?.trim()) return 'portable';
  if (process.versions.electron) {
    return isWritableDir(installDir()) ? 'zip' : 'installed';
  }
  return 'dev';
}

/** Prefer the launcher folder; fall back to the data folder only if it is read-only. */
export function updatesDir(): string {
  const local = path.join(installDir(), 'updates');
  if (isWritableDir(local)) return local;
  return ensureDir(path.join(DATA_DIR, 'updates'));
}

function pickAsset(
  assets: unknown,
  mode: UpdateInstallMode
): { url?: string; name?: string } {
  if (!Array.isArray(assets)) return {};
  const list = (assets as { name?: string; browser_download_url?: string }[]).filter(
    (a) => !!a.browser_download_url
  );
  const find = (re: RegExp) => list.find((a) => re.test(a.name || ''));
  const zip = find(/\.zip$/i);
  const exe = find(/\.exe$/i);
  const msi = find(/\.msi$/i);
  // Portable copies must receive a portable exe; folder copies should never
  // silently download the portable exe (it cannot replace a folder install).
  const asset = mode === 'portable' ? exe || zip || msi : zip || msi || exe;
  return asset ? { url: asset.browser_download_url, name: asset.name } : {};
}

export async function checkForUpdate(feed: string): Promise<UpdateInfo> {
  const current = currentVersion();
  const trimmed = String(feed || '').trim();
  const mode = updateMode();
  if (!trimmed) {
    return {
      configured: false,
      currentVersion: current,
      hasUpdate: false,
      installMode: mode,
      downloadDir: updatesDir(),
    };
  }

  const repo = githubRepo(trimmed);
  if (repo) {
    const data = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`);
    const latest = String(data.tag_name || data.name || '').replace(/^v/i, '');
    if (!latest) throw new Error('这个 GitHub 仓库还没有发布版本');
    const asset = pickAsset(data.assets, mode);
    return {
      configured: true,
      currentVersion: current,
      latestVersion: latest,
      hasUpdate: compareVersions(latest, current) > 0,
      url: asset.url || String(data.html_url || ''),
      assetName: asset.name,
      notes: typeof data.body === 'string' ? data.body.slice(0, 4000) : '',
      publishedAt: String(data.published_at || ''),
      installMode: mode,
      downloadDir: updatesDir(),
    };
  }

  if (!/^https:\/\//i.test(trimmed)) throw new Error('更新源必须是 GitHub 仓库或 HTTPS 地址');
  const data = await fetchJson(trimmed);
  const latest = String(data.latestVersion || data.version || '').replace(/^v/i, '');
  if (!latest) throw new Error('更新清单里缺少 version 字段');
  const url = String(data.url || data.downloadUrl || data.html_url || '');
  return {
    configured: true,
    currentVersion: current,
    latestVersion: latest,
    hasUpdate: compareVersions(latest, current) > 0,
    url: url || undefined,
    assetName: inferAssetName(url) || (typeof data.assetName === 'string' ? data.assetName : undefined),
    notes: typeof data.notes === 'string' ? data.notes : typeof data.body === 'string' ? data.body : '',
    publishedAt: String(data.publishedAt || data.published_at || ''),
    installMode: mode,
    downloadDir: updatesDir(),
  };
}

function inferAssetName(url: string): string | undefined {
  try {
    const base = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    return /\.(exe|msi|zip|7z)$/i.test(base) ? base : undefined;
  } catch {
    return undefined;
  }
}

function verifyZip(file: string): void {
  let zip: AdmZip;
  try {
    zip = new AdmZip(file);
  } catch {
    throw new Error('更新包不是有效的 ZIP 文件');
  }
  const entries = zip.getEntries();
  if (!entries.length) throw new Error('更新包是空的');
  const names = entries.map((entry) => entry.entryName.replace(/\\/g, '/'));
  for (const name of names) {
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) {
      throw new Error('更新包包含不安全的文件路径');
    }
  }
  const hasExe = names.some((name) => /(^|\/)Hoshino Launcher\.exe$/i.test(name));
  const hasPackage = names.some((name) => /resources\/app\/package\.json$/i.test(name));
  if (!hasExe) throw new Error('更新包不完整：缺少 Hoshino Launcher.exe');
  if (!hasPackage) throw new Error('更新包不完整：缺少 resources/app/package.json');
}

function verifyExe(file: string): void {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(2);
    fs.readSync(fd, buf, 0, 2, 0);
    if (buf.toString('latin1') !== 'MZ') throw new Error('下载到的不是有效的 Windows 程序');
  } finally {
    fs.closeSync(fd);
  }
}

function safeName(rawName: string): string {
  const name = path.basename(String(rawName || '').replace(/\\/g, '/')).replace(/[\\/:*?"<>|]/g, '_');
  if (!name || name === '.' || name === '..') throw new Error('更新文件名不合法');
  return name;
}

/** Download an update asset into the launcher's own updates folder. */
export function startUpdateDownload(url: string, rawName: string): { taskId: string } {
  if (!/^https:\/\//i.test(url)) throw new Error('更新下载地址必须是 HTTPS');
  const name = safeName(rawName || 'HoshinoLauncher-update.zip');
  const dest = path.join(updatesDir(), name);
  const task = createTask('update', `下载启动器更新 ${name}`);
  void (async () => {
    try {
      task.update({ current: 0, total: 1, label: '连接更新服务器…' });
      try {
        const head = await fetch(url, { method: 'HEAD' });
        const type = head.headers.get('content-type') || '';
        if (type.includes('text/html')) throw new Error('这个链接指向网页而不是安装包，请填写直接下载地址');
      } catch (err) {
        if (err instanceof Error && err.message.includes('网页而不是安装包')) throw err;
        /* HEAD 不被支持时继续，后面靠真实下载判断 */
      }
      task.log('开始下载更新包，文件较大时可能需要几分钟');
      await downloadFile(url, dest, {
        force: true,
        // 安装包动辄上百 MB，默认 60 秒会在大文件还差一截时超时；
        // 给更新下载留足时间，只在长时间完全没有进展时才由用户取消。
        timeoutMs: 30 * 60_000,
        retries: 1,
        onProgress: (received, total) => {
          const percent = total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0;
          task.update({ current: received, total: Math.max(total, 1), label: `下载更新 ${percent}%` });
        },
      });
      if (/\.zip$/i.test(name)) verifyZip(dest);
      else if (/\.exe$/i.test(name)) verifyExe(dest);
      else throw new Error('更新包格式不支持，请下载 ZIP 或 EXE');
      task.log(`更新安装包已下载：${dest}`);
      task.done({ path: dest, name, installMode: updateMode(), installDir: installDir() });
    } catch (err) {
      task.fail(err);
    }
  })();
  return { taskId: task.id };
}

function isInside(file: string, root: string): boolean {
  const f = path.resolve(file);
  const r = path.resolve(root);
  if (f === r || f.startsWith(r + path.sep)) return true;
  return process.platform === 'win32' && f.toLowerCase().startsWith(r.toLowerCase() + path.sep);
}

const APPLY_SCRIPT = String.raw`param(
  [Parameter(Mandatory=$true)][int]$ParentPid,
  [Parameter(Mandatory=$true)][string]$InstallDir,
  [Parameter(Mandatory=$true)][string]$Asset,
  [Parameter(Mandatory=$true)][ValidateSet('zip','exe')][string]$Mode,
  [string]$TargetExe = ''
)
$ErrorActionPreference = 'Stop'
$log = Join-Path $PSScriptRoot 'apply-update.log'
function Write-Log([string]$Message) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
}
function Start-Launcher([string]$Path) {
  # Start-Process can block for minutes while Windows scans a freshly replaced,
  # unsigned 250 MB exe. Win32_Process.Create returns as soon as the process is
  # created, so the helper can finish and release its files immediately.
  try {
    $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ('"' + $Path + '"') }
    if ($created.ReturnValue -ne 0) { throw ('WMI returned ' + $created.ReturnValue) }
    Write-Log "started $Path (pid $($created.ProcessId))"
  } catch {
    Write-Log ('WMI start failed: ' + $_.Exception.Message)
    Start-Process -FilePath $Path -WorkingDirectory $InstallDir
  }
}
try {
  Write-Log "waiting for launcher pid $ParentPid"
  $deadline = (Get-Date).AddMinutes(10)
  while (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) {
    if ((Get-Date) -gt $deadline) { throw 'launcher did not exit within 10 minutes' }
    Start-Sleep -Milliseconds 400
  }
  Start-Sleep -Milliseconds 1200
  if ($Mode -eq 'zip') {
    $stage = Join-Path $PSScriptRoot ('stage-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    Write-Log "extracting $Asset"
    Expand-Archive -LiteralPath $Asset -DestinationPath $stage -Force
    $exe = Get-ChildItem -LiteralPath $stage -Filter 'Hoshino Launcher.exe' -File -Recurse | Select-Object -First 1
    if (-not $exe) { throw 'update archive is missing Hoshino Launcher.exe' }
    $sourceRoot = $exe.DirectoryName
    Write-Log "copying $sourceRoot -> $InstallDir"
    & robocopy $sourceRoot $InstallDir /E /IS /IT /R:2 /W:1 /NFL /NDL /NJH /NJS | Out-Null
    $copyCode = $LASTEXITCODE
    if ($copyCode -ge 8) { throw "robocopy failed with exit code $copyCode" }
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $Asset -Force -ErrorAction SilentlyContinue
    $startExe = Join-Path $InstallDir 'Hoshino Launcher.exe'
    if (-not (Test-Path -LiteralPath $startExe)) { throw 'updated launcher exe not found' }
    Write-Log "starting $startExe"
    Start-Launcher $startExe
  } else {
    if ([string]::IsNullOrWhiteSpace($TargetExe)) { throw 'target exe is empty' }
    Write-Log "replacing $TargetExe with $Asset"
    for ($i = 0; $i -lt 30; $i++) {
      try {
        Copy-Item -LiteralPath $Asset -Destination $TargetExe -Force
        break
      } catch {
        if ($i -eq 29) { throw }
        Start-Sleep -Milliseconds 500
      }
    }
    Remove-Item -LiteralPath $Asset -Force -ErrorAction SilentlyContinue
    Write-Log "starting $TargetExe"
    Start-Launcher $TargetExe
  }
  Write-Log 'update finished'
} catch {
  Write-Log ('update failed: ' + $_.Exception.Message)
  $fallback = Join-Path $InstallDir 'Hoshino Launcher.exe'
  if (Test-Path -LiteralPath $fallback) {
    try { Start-Launcher $fallback } catch {}
  }
  exit 1
}
`;

function launchHelper(options: {
  mode: 'zip' | 'exe';
  asset: string;
  targetExe?: string;
}): UpdateInstallResult {
  const dir = updatesDir();
  const script = path.join(dir, `apply-update-${Date.now()}.ps1`);
  fs.writeFileSync(script, APPLY_SCRIPT, 'utf8');
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-WindowStyle',
    'Hidden',
    '-File',
    script,
    '-ParentPid',
    String(process.pid),
    '-InstallDir',
    installDir(),
    '-Asset',
    options.asset,
    '-Mode',
    options.mode,
  ];
  if (options.targetExe) args.push('-TargetExe', options.targetExe);

  // A detached Node child still inherits the launcher's job object on Windows
  // and can be killed the moment the launcher exits. Win32_Process.Create lets
  // the WMI provider own the helper instead, so it survives the exit.
  const quote = (value: string) => (/[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value);
  const commandLine = ['powershell.exe', ...args].map(quote).join(' ');
  const psCommand =
    `$ErrorActionPreference='Stop'; ` +
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create ` +
    `-Arguments @{CommandLine='${commandLine.replace(/'/g, "''")}'}; ` +
    `if ($r.ReturnValue -ne 0) { throw ('WMI returned ' + $r.ReturnValue) }; ` +
    `Write-Output $r.ProcessId`;
  const launched = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCommand],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  );
  if (launched.error || launched.status !== 0) {
    const detail = (launched.stderr || launched.error?.message || '').trim().slice(0, 300);
    throw new Error(`无法启动更新助手${detail ? `：${detail}` : ''}`);
  }
  return {
    ok: true,
    restarting: true,
    mode: updateMode(),
    installDir: installDir(),
    targetExe: options.targetExe,
    message: '更新将在启动器退出后自动替换文件并重新启动',
  };
}

/** Install a downloaded update. ZIP replaces the app folder; EXE replaces a portable exe. */
export function installUpdate(rawPath: string): UpdateInstallResult {
  const file = path.resolve(String(rawPath || ''));
  const root = path.resolve(updatesDir());
  if (!isInside(file, root) || !fs.existsSync(file)) {
    throw new Error('更新文件不存在，或不在启动器更新目录内');
  }
  const mode = updateMode();
  if (mode === 'dev') {
    throw new Error('开发模式不支持自动覆盖启动器，请用打包后的版本测试更新');
  }
  if (mode === 'installed') {
    throw new Error('启动器所在目录不可写，请把启动器解压到可写目录后再更新');
  }
  const ext = path.extname(file).toLowerCase();
  if (ext === '.zip') {
    if (mode !== 'zip') {
      throw new Error('便携版请下载 portable exe 更新包；当前下载的是 ZIP');
    }
    verifyZip(file);
    return launchHelper({
      mode: 'zip',
      asset: file,
      targetExe: path.join(installDir(), 'Hoshino Launcher.exe'),
    });
  }
  if (ext === '.exe') {
    if (mode !== 'portable') {
      throw new Error('文件夹版请下载 ZIP 更新包，不要使用 portable exe');
    }
    verifyExe(file);
    const portableFile = process.env.PORTABLE_EXECUTABLE_FILE?.trim();
    if (!portableFile) throw new Error('无法确定便携版 exe 的位置');
    return launchHelper({ mode: 'exe', asset: file, targetExe: portableFile });
  }
  throw new Error('只支持 ZIP 或 portable exe 更新包');
}
