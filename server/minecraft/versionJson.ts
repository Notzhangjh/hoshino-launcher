/**
 * Minecraft version JSON model, OS rule evaluation, inheritance merging and
 * maven/artifact path helpers shared by the installer, launcher and scanner.
 */
import os from 'node:os';
import path from 'node:path';

export interface VersionRuleOs {
  name?: string;
  arch?: string;
  version?: string;
}

export interface VersionRule {
  action: 'allow' | 'disallow';
  os?: VersionRuleOs;
  features?: Record<string, boolean>;
}

export interface VersionArgument {
  rules?: VersionRule[];
  value: string | string[];
}

export type VersionArgumentList = (string | VersionArgument)[];

export interface LibraryDownload {
  path: string;
  sha1?: string;
  size?: number;
  url: string;
}

export interface VersionLibrary {
  name: string;
  url?: string;
  sha1?: string;
  md5?: string;
  size?: number;
  downloads?: {
    artifact?: LibraryDownload;
    classifiers?: Record<string, LibraryDownload>;
  };
  natives?: Record<string, string>;
  extract?: { exclude?: string[] };
  rules?: VersionRule[];
  clientreq?: boolean;
  serverreq?: boolean;
}

export interface VersionLoggingFile {
  id: string;
  sha1: string;
  size: number;
  url: string;
}

export interface VersionJson {
  id: string;
  type?: string;
  mainClass?: string;
  inheritsFrom?: string;
  assets?: string;
  assetIndex?: { id: string; sha1?: string; size?: number; url?: string; totalSize?: number };
  downloads?: {
    client?: { sha1?: string; size?: number; url: string };
    server?: { sha1?: string; size?: number; url: string };
  };
  libraries?: VersionLibrary[];
  arguments?: { game?: VersionArgumentList; jvm?: VersionArgumentList };
  minecraftArguments?: string;
  javaVersion?: { component?: string; majorVersion?: number };
  logging?: {
    client?: { argument: string; file: VersionLoggingFile; type?: string };
  };
  releaseTime?: string;
  time?: string;
  minimumLauncherVersion?: number;
  complianceLevel?: number;
  /** Hoshino install metadata (game version / loader), written by the installer. */
  _hoshino?: {
    gameVersion?: string;
    loader?: string;
    loaderVersion?: string;
    installedAt?: string;
    isolated?: boolean;
  };
  /** Legacy Moonlight metadata, kept readable for already installed versions. */
  _moonlight?: {
    gameVersion?: string;
    loader?: string;
    loaderVersion?: string;
    installedAt?: string;
    isolated?: boolean;
  };
  [key: string]: unknown;
}

export interface ResolvedLibrary {
  lib: VersionLibrary;
  /** Absolute path of the classpath artifact (null for dedicated natives). */
  classPath: string | null;
  /** Absolute path of the native jar to extract (null when not a native). */
  nativeJar: string | null;
  download?: { url: string; dest: string; sha1?: string; size?: number; label: string };
  nativeDownload?: { url: string; dest: string; sha1?: string; size?: number; label: string };
  exclude?: string[];
}

const OS_NAME = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
const OS_ARCH = process.arch === 'x64' ? 'x86_64' : process.arch === 'ia32' ? 'x86' : process.arch;

function ruleMatches(rule: VersionRule, features: Record<string, boolean>): boolean {
  if (rule.os) {
    if (rule.os.name && rule.os.name !== OS_NAME) return false;
    if (rule.os.arch && rule.os.arch !== OS_ARCH) return false;
    if (rule.os.version) {
      try {
        if (!new RegExp(rule.os.version).test(os.release())) return false;
      } catch {
        /* broken regex in a version json: ignore the version constraint */
      }
    }
  }
  if (rule.features) {
    for (const [key, value] of Object.entries(rule.features)) {
      if (Boolean(features[key]) !== value) return false;
    }
  }
  return true;
}

/** Evaluate a rules array; no rules means "allowed". */
export function isAllowed(rules: VersionRule[] | undefined, features: Record<string, boolean> = {}): boolean {
  if (!rules || rules.length === 0) return true;
  let allowed = false;
  for (const rule of rules) {
    if (ruleMatches(rule, features)) allowed = rule.action === 'allow';
  }
  return allowed;
}

/** Flatten an arguments list, dropping entries whose rules do not match. */
export function formatArguments(list: VersionArgumentList | undefined, features: Record<string, boolean> = {}): string[] {
  if (!list) return [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item === 'string') {
      out.push(item);
      continue;
    }
    if (!isAllowed(item.rules, features)) continue;
    if (Array.isArray(item.value)) out.push(...item.value);
    else out.push(item.value);
  }
  return out;
}

/** Parse `group:artifact:version[:classifier][@ext]` into a maven relative path. */
export function mavenRelativePath(name: string): string {
  let coord = name;
  let ext = 'jar';
  const at = coord.lastIndexOf('@');
  if (at > 0) {
    ext = coord.slice(at + 1) || 'jar';
    coord = coord.slice(0, at);
  }
  const parts = coord.split(':');
  const group = parts[0] ?? '';
  const artifact = parts[1] ?? '';
  const version = parts[2] ?? '';
  const classifier = parts[3];
  if (!group || !artifact || !version) return `${artifact || coord}-${version || 'unknown'}.${ext}`;
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.${ext}`;
  return [...group.split('.'), artifact, version, file].join('/');
}

/** Classifier segment of a maven coordinate, if any. */
export function mavenClassifier(name: string): string | undefined {
  const coord = name.includes('@') ? name.slice(0, name.lastIndexOf('@')) : name;
  return coord.split(':')[3];
}

export function isNativeLibrary(lib: VersionLibrary): boolean {
  if (lib.natives && Object.keys(lib.natives).length > 0) return true;
  const classifier = mavenClassifier(lib.name);
  return Boolean(classifier && /^natives/i.test(classifier));
}

function joinUrl(base: string, relative: string): string {
  return `${base.replace(/\/+$/, '')}/${relative.replace(/^\/+/, '')}`;
}

/**
 * Resolve every client library (artifact + native classifier) into a concrete
 * on-disk path and download descriptor.
 */
export function resolveLibraries(json: VersionJson, librariesDir: string, mavenRoot = 'https://libraries.minecraft.net/'): ResolvedLibrary[] {
  const out: ResolvedLibrary[] = [];
  const seenDest = new Set<string>();
  for (const lib of json.libraries ?? []) {
    if (!lib || typeof lib.name !== 'string') continue;
    if (!isAllowed(lib.rules)) continue;

    const nativeClassifier = lib.natives?.['windows'];
    const dedicatedNative = !nativeClassifier && isNativeLibrary(lib);
    const artifact = lib.downloads?.artifact;
    const relativePath = artifact?.path ?? mavenRelativePath(lib.name);
    const dest = path.join(librariesDir, relativePath);
    const baseUrl = lib.url || mavenRoot;

    let entry: ResolvedLibrary | null = null;
    if (dedicatedNative) {
      // Modern format: the library entry itself IS the native jar.
      if (!seenDest.has(path.resolve(dest))) {
        seenDest.add(path.resolve(dest));
        entry = {
          lib,
          classPath: null,
          nativeJar: dest,
          download: {
            url: artifact?.url ?? joinUrl(baseUrl, relativePath),
            dest,
            sha1: artifact?.sha1 ?? lib.sha1,
            size: artifact?.size ?? lib.size,
            label: path.basename(relativePath),
          },
          exclude: lib.extract?.exclude,
        };
      }
    } else if (lib.natives) {
      // Legacy format: artifact is a normal classpath jar, natives live in a classifier.
      const classDest = path.join(librariesDir, relativePath);
      const classifierDownload = nativeClassifier ? lib.downloads?.classifiers?.[nativeClassifier] : undefined;
      let nativeJar: string | null = null;
      let nativeDownload: ResolvedLibrary['nativeDownload'];
      if (nativeClassifier) {
        const nativePath = classifierDownload?.path ?? mavenRelativePath(`${lib.name}:${nativeClassifier}`);
        nativeJar = path.join(librariesDir, nativePath);
        nativeDownload = {
          url: classifierDownload?.url ?? joinUrl(baseUrl, nativePath),
          dest: nativeJar,
          sha1: classifierDownload?.sha1,
          size: classifierDownload?.size,
          label: path.basename(nativePath),
        };
      }
      if (!seenDest.has(path.resolve(classDest)) || nativeDownload) {
        seenDest.add(path.resolve(classDest));
        entry = {
          lib,
          classPath: classDest,
          nativeJar,
          download: {
            url: artifact?.url ?? joinUrl(baseUrl, relativePath),
            dest: classDest,
            sha1: artifact?.sha1 ?? lib.sha1,
            size: artifact?.size ?? lib.size,
            label: path.basename(relativePath),
          },
          nativeDownload,
          exclude: lib.extract?.exclude,
        };
      }
    } else {
      if (!seenDest.has(path.resolve(dest))) {
        seenDest.add(path.resolve(dest));
        entry = {
          lib,
          classPath: dest,
          nativeJar: null,
          download: {
            url: artifact?.url ?? joinUrl(baseUrl, relativePath),
            dest,
            sha1: artifact?.sha1 ?? lib.sha1,
            size: artifact?.size ?? lib.size,
            label: path.basename(relativePath),
          },
        };
      }
    }
    if (entry) out.push(entry);
  }
  return out;
}

/**
 * Libraries that belong on the JVM classpath.
 *
 * Modern versions (1.19+) ship native jars as ordinary artifacts with no
 * `natives` map; the official launcher puts them on the classpath and LWJGL
 * extracts the shared library itself, so they must be included here.
 */
export function classpathLibraries(resolved: ResolvedLibrary[]): ResolvedLibrary[] {
  return resolved.filter((r) => Boolean(r.classPath) || Boolean(r.nativeJar));
}

function uniqueLibraries(child: VersionLibrary[] | undefined, parent: VersionLibrary[] | undefined): VersionLibrary[] {
  const seen = new Set<string>();
  const out: VersionLibrary[] = [];
  for (const lib of [...(child ?? []), ...(parent ?? [])]) {
    if (!lib || typeof lib.name !== 'string') continue;
    const key = lib.name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(lib);
  }
  return out;
}

/**
 * Merge a loader/parent json into a self-contained child json.
 * Child entries win; library lists are concatenated (child first) and
 * argument lists are appended (child first) like the vanilla launcher does.
 */
export function mergeVersionJson(child: VersionJson, parent: VersionJson, targetId: string): VersionJson {
  const merged: VersionJson = {
    ...parent,
    ...child,
    id: targetId,
    libraries: uniqueLibraries(child.libraries, parent.libraries),
    mainClass: child.mainClass ?? parent.mainClass,
    arguments: {
      game: [...(child.arguments?.game ?? []), ...(parent.arguments?.game ?? [])],
      jvm: [...(child.arguments?.jvm ?? []), ...(parent.arguments?.jvm ?? [])],
    },
  };
  if (!child.arguments && !parent.arguments) delete merged.arguments;
  merged.minecraftArguments = child.minecraftArguments ?? parent.minecraftArguments;
  if (!merged.minecraftArguments) delete merged.minecraftArguments;
  merged.assetIndex = child.assetIndex ?? parent.assetIndex;
  merged.assets = child.assets ?? parent.assets;
  merged.downloads = { ...parent.downloads, ...child.downloads };
  merged.logging = child.logging ?? parent.logging;
  merged.javaVersion = child.javaVersion ?? parent.javaVersion;
  merged.type = child.type ?? parent.type;
  merged.releaseTime = child.releaseTime ?? parent.releaseTime;
  merged.time = child.time ?? parent.time;
  merged.inheritsFrom = child.inheritsFrom ?? parent.id;
  return merged;
}
