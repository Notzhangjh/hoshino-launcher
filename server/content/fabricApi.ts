/**
 * Fabric API matching for version installation.
 *
 * Fabric API is published on Modrinth under the "fabric-api" project. Its
 * versions are keyed by exact Minecraft version, so picking the newest
 * matching release gives both a compatible and up-to-date build.
 */
import type { ContentFile, ContentVersion } from '../../shared/types.js';
import { modrinthVersions } from './modrinth.js';

export interface FabricApiMatch {
  version: ContentVersion;
  file: ContentFile;
}

function isFabricLoader(loader: string | undefined): boolean {
  const value = (loader || '').toLowerCase();
  return value === 'fabric' || value === 'quilt';
}

function primaryFile(version: ContentVersion): ContentFile | undefined {
  return version.files.find((f) => f.primary) ?? version.files[0];
}

function newestFirst(a: ContentVersion, b: ContentVersion): number {
  return a.datePublished < b.datePublished ? 1 : -1;
}

/**
 * Return the best Fabric API build for a Minecraft version. Only versions
 * that explicitly list the requested game version are considered, and a
 * stable release is preferred over beta/alpha builds.
 */
export async function matchFabricApi(
  gameVersion: string,
  loader = 'fabric',
): Promise<FabricApiMatch | null> {
  if (!gameVersion || !isFabricLoader(loader)) return null;
  const versions = await modrinthVersions('fabric-api', {
    gameVersion,
    loader: 'fabric',
  });
  const compatible = versions
    .filter((v) => v.gameVersions.includes(gameVersion) && primaryFile(v))
    .sort(newestFirst);
  if (compatible.length === 0) return null;
  const stable = compatible.find((v) => v.versionType === 'release');
  const version = stable ?? compatible[0];
  const file = primaryFile(version);
  return file ? { version, file } : null;
}
