import { api } from './api';
import type {
  ContentProject,
  ContentProjectDetail,
  ContentSearchQuery,
  ContentSearchResult,
  FabricApiMatchInfo,
  InstallContentRequest,
  InstanceContent,
  InstallVersionRequest,
  LaunchedGame,
  LaunchTaskResponse,
  LoaderOption,
  LocalVersion,
  RemoteVersion,
} from '@shared/types';

export const launcherApi = {
  remoteVersions: () => api.get<RemoteVersion[]>('/versions/remote'),
  localVersions: () => api.get<LocalVersion[]>('/versions/local'),
  loaders: (mcVersion: string, type: string) =>
    api.get<LoaderOption[]>(`/versions/loaders?mcVersion=${encodeURIComponent(mcVersion)}&type=${encodeURIComponent(type)}`),
  installVersion: (req: InstallVersionRequest) => api.post<{ taskId: string }>('/versions/install', req),
  launchVersion: (versionId: string, playerName: string) =>
    api.post<LaunchedGame>('/versions/launch', { versionId, playerName }),
  launchTask: (versionId: string, playerName?: string, accountId?: string) =>
    api.post<LaunchTaskResponse>('/versions/launch-task', { versionId, playerName, accountId }),
  repairVersion: (versionId: string, full = true) =>
    api.post<{ taskId: string }>(`/versions/${encodeURIComponent(versionId)}/repair`, { full }),
  deleteVersion: (id: string) => api.del<{ ok: true }>(`/versions/${encodeURIComponent(id)}`),
  versionDetail: (id: string) => api.get<LocalVersion>(`/versions/${encodeURIComponent(id)}`),

  searchContent: (query: ContentSearchQuery) => {
    const params = new URLSearchParams();
    Object.entries(query).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    });
    return api.get<ContentSearchResult>(`/content/search?${params.toString()}`);
  },
  contentProject: (source: string, id: string | number, options?: { gameVersion?: string; loader?: string }) => {
    const params = new URLSearchParams({ source, id: String(id) });
    if (options?.gameVersion) params.set('gameVersion', options.gameVersion);
    if (options?.loader) params.set('loader', options.loader);
    return api.get<ContentProjectDetail>(`/content/project?${params.toString()}`);
  },
  fabricApiVersion: (gameVersion: string, loader = 'fabric') =>
    api.get<FabricApiMatchInfo>(
      `/content/fabric-api?gameVersion=${encodeURIComponent(gameVersion)}&loader=${encodeURIComponent(loader)}`,
    ),
  installContent: (req: InstallContentRequest) => api.post<{ taskId: string }>('/content/install', req),

  instanceContent: (instanceId: string) => api.get<InstanceContent>(`/instances/${encodeURIComponent(instanceId)}/content`),
  toggleContent: (instanceId: string, file: string) =>
    api.post<{ enabled: boolean }>(`/instances/${encodeURIComponent(instanceId)}/content/toggle`, { file }),
  deleteContentFile: (instanceId: string, file: string) =>
    api.del<{ ok: true }>(`/instances/${encodeURIComponent(instanceId)}/content/file?file=${encodeURIComponent(file)}`),
  openInstanceFolder: (instanceId: string, sub?: string) =>
    api.post<{ ok: true }>(`/instances/${encodeURIComponent(instanceId)}/content/open`, { sub }),
};

export type { ContentProject };
