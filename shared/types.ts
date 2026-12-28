/** Shared types between the Node backend and the React renderer. */

export type LoaderType = 'vanilla' | 'fabric' | 'quilt' | 'forge' | 'neoforge';

export type ContentSource = 'modrinth' | 'curseforge' | 'mcmod';

export type ContentType = 'mod' | 'resourcepack' | 'shader' | 'modpack' | 'datapack' | 'world';

export type DownloadSource = 'auto' | 'official' | 'bmclapi';

export interface Settings {
  gameDir: string;
  javaPath: string;
  memoryMB: number;
  jvmArgs: string;
  downloadSource: DownloadSource;
  /** Optional CurseForge API key; without it CF search is disabled and only direct/slug access works. */
  cfApiKey: string;
  playerName: string;
  themeColor: string;
  themeMode: 'light' | 'dark';
  /** Custom background image file name; only rendered on the Home (launch) page. */
  homeBackground: string;
  /** Opacity of the Home background image, between 0.05 and 0.95. */
  homeBackgroundOpacity: number;
  versionIsolation: boolean;
  /** Check and complete missing game files before every launch (PCL2-style). */
  autoRepairFiles: boolean;
  language: 'zh-CN';
  /** GitHub「owner/repo」或返回更新清单 JSON 的地址；空表示不检查更新。 */
  updateFeed: string;
  /** 启动时自动检查一次更新。 */
  autoCheckUpdate: boolean;
}

export interface AccountInfo {
  /** Stable local id: `microsoft:<uuid>` or `offline:<uuid>`. */
  id: string;
  type: 'microsoft' | 'offline';
  name: string;
  uuid: string;
  avatarUrl?: string;
  /** 正版令牌到期时间（ISO），离线账户为空。 */
  expiresAt?: string;
}

export interface AccountList {
  accounts: AccountInfo[];
  activeId: string | null;
}

export interface MicrosoftLoginChallenge {
  id: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface MicrosoftLoginStatus {
  status: 'pending' | 'ok';
  account?: AccountInfo;
}

export type UpdateInstallMode = 'zip' | 'portable' | 'dev' | 'installed';

export interface UpdateInfo {
  configured: boolean;
  currentVersion: string;
  latestVersion?: string;
  hasUpdate: boolean;
  url?: string;
  notes?: string;
  publishedAt?: string;
  assetName?: string;
  /** How this launcher copy is deployed: folder/zip, portable exe, dev checkout, or read-only install. */
  installMode?: UpdateInstallMode;
  /** Directory the downloaded package will be written to (prefers the launcher folder). */
  downloadDir?: string;
}

export interface UpdateInstallResult {
  ok: boolean;
  /** True when the launcher should quit and the helper will restart it. */
  restarting: boolean;
  mode: UpdateInstallMode;
  installDir: string;
  targetExe?: string;
  message?: string;
}

export interface JavaInfo {
  path: string;
  version: string;
  major: number;
  vendor: string;
  arch: string;
}

export interface RemoteVersion {
  id: string;
  type: 'release' | 'snapshot' | 'old_beta' | 'old_alpha';
  url: string;
  time: string;
  releaseTime: string;
  sha1?: string;
}

export interface VersionManifest {
  latest: { release: string; snapshot: string };
  versions: RemoteVersion[];
}

export interface LocalVersion {
  id: string;
  /** Raw version id in the version json (for loader installs, e.g. 1.21.1). */
  gameVersion: string;
  type: string;
  loader: LoaderType;
  loaderVersion?: string;
  path: string;
  modCount: number;
  resourcePackCount: number;
  shaderPackCount: number;
  lastPlayed?: string;
  totalSizeBytes?: number;
  broken?: boolean;
}

export interface LoaderOption {
  type: LoaderType;
  name: string;
  versions: { version: string; stable: boolean }[];
}

export interface InstallVersionRequest {
  /** Vanilla version id, e.g. "1.21.1". */
  gameVersion: string;
  loader?: { type: LoaderType; version?: string };
  /** Display name for the installed version. Defaults to a generated name. */
  name?: string;
  /** Install the version in its own folder (mods/resources isolated). */
  isolated?: boolean;
  /** Also install the best matching Fabric API build after installing Fabric. */
  installFabricApi?: boolean;
}

export interface VersionDetail {
  id: string;
  type: string;
  releaseTime: string;
  javaMajor: number;
  mainClass: string;
  assetIndex: string;
  libraries: number;
  mods: number;
  resourcePacks: number;
  shaderPacks: number;
  loader: LoaderType;
  loaderVersion?: string;
  gameVersion: string;
  sizeBytes: number;
}

export interface LaunchedGame {
  pid: number;
  versionId: string;
  logFile: string;
  startedAt: string;
}

/** Stages shown by the launch screen, in display order. */
export type LaunchStage = 'prepare' | 'auth' | 'java' | 'files' | 'process' | 'window' | 'done';

export interface LaunchProgress {
  /** Overall progress, 0-100. */
  percent: number;
  stage: LaunchStage;
  label: string;
  detail?: string;
}

export interface LaunchTaskResponse {
  taskId: string;
  task: TaskInfo;
}

export type TaskState = 'running' | 'done' | 'error' | 'cancelled';

export interface TaskProgress {
  current: number;
  total: number;
  label: string;
  speed?: number;
  /** Launch task stage key, when the task drives the launch screen. */
  stage?: LaunchStage;
  /** Extra human-readable line shown under the progress bar. */
  detail?: string;
}

export interface TaskInfo {
  id: string;
  kind: string;
  title: string;
  state: TaskState;
  progress: TaskProgress;
  error?: string;
  startedAt: string;
  finishedAt?: string;
  result?: unknown;
}

export interface TaskEvent {
  type: 'task' | 'log';
  task?: TaskInfo;
  taskId?: string;
  line?: string;
}

export interface ContentProject {
  id: string;
  source: ContentSource;
  type: ContentType;
  slug: string;
  title: string;
  description: string;
  author: string;
  iconUrl?: string;
  downloads: number;
  follows: number;
  categories: string[];
  gameVersions: string[];
  loaders: string[];
  updatedAt?: string;
  url: string;
  /** Extra links, e.g. CurseForge / Modrinth / GitHub from MC百科. */
  links?: { label: string; url: string }[];
  /** MC百科 class id used for bridging. */
  mcmodId?: string;
}

export interface ContentFile {
  name: string;
  url: string;
  size: number;
  sha1?: string;
  /** Modrinth version id / CurseForge file id. */
  id?: string;
  primary?: boolean;
}

export interface ContentDependency {
  projectId?: string;
  versionId?: string;
  name: string;
  type: 'required' | 'optional' | 'incompatible' | 'embedded';
  source?: ContentSource;
}

export interface ContentVersion {
  id: string;
  name: string;
  versionNumber: string;
  gameVersions: string[];
  loaders: string[];
  datePublished: string;
  downloads: number;
  files: ContentFile[];
  dependencies: ContentDependency[];
  /** Release channel from the source, when it exposes one. */
  versionType?: string;
  /**
   * A download page that has to be opened in the browser (for example
   * MC百科's captcha-protected download page) instead of a direct file URL.
   */
  externalUrl?: string;
}

export interface ContentProjectDetail extends ContentProject {
  body?: string;
  versions: ContentVersion[];
  /** MC百科's captcha-protected download page, when the project has one. */
  downloadUrl?: string;
}

export interface FabricApiMatchInfo {
  found: boolean;
  gameVersion: string;
  versionId?: string;
  versionNumber?: string;
  name?: string;
  versionType?: string;
  datePublished?: string;
  fileName?: string;
  url?: string;
  size?: number;
  sha1?: string;
}

export interface ContentSearchResult {
  hits: ContentProject[];
  offset: number;
  limit: number;
  total: number;
  source: ContentSource;
}

export interface ContentSearchQuery {
  source: ContentSource;
  type: ContentType;
  query: string;
  gameVersion?: string;
  loader?: string;
  offset?: number;
  limit?: number;
  sort?: 'relevance' | 'downloads' | 'updated' | 'newest';
  category?: string;
}

export interface LocalContentEntry {
  fileName: string;
  enabled: boolean;
  size: number;
  sha1?: string;
  title?: string;
  iconUrl?: string;
  projectId?: string;
  source?: ContentSource;
  version?: string;
  modrinthId?: string;
}

export interface InstanceContent {
  mods: LocalContentEntry[];
  resourcePacks: LocalContentEntry[];
  shaderPacks: LocalContentEntry[];
}

export interface InstallContentRequest {
  source: ContentSource;
  projectId: string;
  versionId?: string;
  instanceId: string;
  type: ContentType;
}

export interface SystemInfo {
  platform: string;
  arch: string;
  totalMemMB: number;
  freeMemMB: number;
  appVersion: string;
  dataDir: string;
  gameDir: string;
  java: JavaInfo[];
  cpu: string;
}

export interface AppEventMap {
  task: TaskEvent;
}
