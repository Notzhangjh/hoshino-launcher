import { useEffect, useMemo, useState } from 'react';
import {
  Boxes,
  DownloadCloud,
  FolderOpen,
  Play,
  RefreshCw,
  Search,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { useLaunchScreen } from '../state/LaunchScreen';
import { useTaskCenter } from '../state/TaskCenter';
import { useSelectedVersion } from '../state/useSelectedVersion';
import { launcherApi } from '../services';
import { api } from '../api';
import { navigate } from '../router';
import { ConfirmDialog, EmptyState, PageHeader, Spinner, Tag } from '../components/ui';
import { loaderClass, loaderLabel, loaderShort } from '../format';
import type { FabricApiMatchInfo, LoaderType, LocalVersion, RemoteVersion } from '@shared/types';

const LOADERS: { type: LoaderType; label: string }[] = [
  { type: 'vanilla', label: '原版' },
  { type: 'fabric', label: 'Fabric' },
  { type: 'quilt', label: 'Quilt' },
  { type: 'forge', label: 'Forge' },
  { type: 'neoforge', label: 'NeoForge' },
];

export default function Versions() {
  const { versions, loadingVersions, refreshVersions, settings, versionsError } = useApp();
  const { toast } = useTaskCenter();
  const { start } = useLaunchScreen();
  const { selected, select } = useSelectedVersion(versions);

  const [filter, setFilter] = useState('');
  const [deleting, setDeleting] = useState<LocalVersion | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [repairingId, setRepairingId] = useState('');

  const [remote, setRemote] = useState<RemoteVersion[] | null>(null);
  const [remoteError, setRemoteError] = useState('');
  const [remoteQuery, setRemoteQuery] = useState('');
  const [gameVersion, setGameVersion] = useState('');
  const [loader, setLoader] = useState<LoaderType>('vanilla');
  const [loaderVersions, setLoaderVersions] = useState<{ version: string; stable: boolean }[] | null>(null);
  const [loaderVersion, setLoaderVersion] = useState('');
  const [name, setName] = useState('');
  const [installing, setInstalling] = useState(false);
  const [fabricApi, setFabricApi] = useState<FabricApiMatchInfo | null>(null);
  const [fabricApiLoading, setFabricApiLoading] = useState(false);
  const [installFabricApi, setInstallFabricApi] = useState(true);

  useEffect(() => {
    launcherApi
      .remoteVersions()
      .then((list) => {
        setRemote(list);
        const release = list.find((v) => v.type === 'release');
        setGameVersion(release?.id || list[0]?.id || '');
      })
      .catch((e) => setRemoteError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    if (!gameVersion || loader === 'vanilla') {
      setLoaderVersions(null);
      setLoaderVersion('');
      return;
    }
    let alive = true;
    setLoaderVersions(null);
    setLoaderVersion('');
    launcherApi
      .loaders(gameVersion, loader)
      .then((groups) => {
        if (!alive) return;
        const flat = (groups || []).flatMap((g) => g.versions || []);
        setLoaderVersions(flat);
        setLoaderVersion(flat[0]?.version || '');
      })
      .catch(() => {
        if (!alive) return;
        setLoaderVersions([]);
        setLoaderVersion('');
      });
    return () => {
      alive = false;
    };
  }, [gameVersion, loader]);

  useEffect(() => {
    if (!gameVersion) return;
    setName(loader === 'vanilla' ? gameVersion : `${gameVersion}-${loaderLabel(loader)}`);
  }, [gameVersion, loader]);

  useEffect(() => {
    if (loader !== 'fabric' || !gameVersion) {
      setFabricApi(null);
      setFabricApiLoading(false);
      setInstallFabricApi(false);
      return;
    }
    let alive = true;
    setFabricApi(null);
    setFabricApiLoading(true);
    setInstallFabricApi(true);
    launcherApi
      .fabricApiVersion(gameVersion, 'fabric')
      .then((info) => {
        if (!alive) return;
        setFabricApi(info.found ? info : null);
        setInstallFabricApi(info.found);
      })
      .catch(() => {
        if (!alive) return;
        setFabricApi(null);
        setInstallFabricApi(false);
      })
      .finally(() => {
        if (alive) setFabricApiLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [gameVersion, loader]);

  const filteredLocal = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return versions;
    return versions.filter((v) => `${v.id} ${v.gameVersion} ${v.loader}`.toLowerCase().includes(q));
  }, [versions, filter]);

  const filteredRemote = useMemo(() => {
    if (!remote) return [];
    const q = remoteQuery.trim().toLowerCase();
    const list = q ? remote.filter((v) => v.id.toLowerCase().includes(q)) : remote;
    return list.slice(0, 120);
  }, [remote, remoteQuery]);

  async function install() {
    if (!gameVersion || installing) return;
    if (loader !== 'vanilla' && !loaderVersion) {
      toast('还没有可用的加载器版本', 'error');
      return;
    }
    setInstalling(true);
    try {
      await launcherApi.installVersion({
        gameVersion,
        loader: loader === 'vanilla' ? undefined : { type: loader, version: loaderVersion || undefined },
        name: name.trim() || undefined,
        isolated: settings?.versionIsolation,
        installFabricApi: loader === 'fabric' && installFabricApi && !!fabricApi,
      });
      toast('已加入安装队列，进度见右下角', 'info');
    } catch (e) {
      toast(e instanceof Error ? e.message : '安装失败', 'error');
    } finally {
      setInstalling(false);
    }
  }

  async function launch(v: LocalVersion) {
    await start(v);
  }

  async function repair(v: LocalVersion) {
    if (repairingId) return;
    setRepairingId(v.id);
    try {
      await launcherApi.repairVersion(v.id, true);
      toast(`正在补全 ${v.id} 的文件，进度见右下角`, 'info');
    } catch (e) {
      toast(e instanceof Error ? e.message : '补全失败', 'error');
    } finally {
      setRepairingId('');
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await launcherApi.deleteVersion(deleting.id);
      toast(`已删除 ${deleting.id}`, 'success');
      setDeleting(null);
      await refreshVersions();
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败', 'error');
    } finally {
      setDeleteBusy(false);
    }
  }

  async function openFolder(v: LocalVersion) {
    try {
      await api.post('/system/open-folder', { path: v.path });
    } catch (e) {
      toast(e instanceof Error ? e.message : '无法打开目录', 'error');
    }
  }

  return (
    <div className="page">
      <PageHeader
        title="游戏版本"
        sub="安装、启动或整理本机的 Minecraft 版本"
        actions={
          <button className="btn ghost" onClick={() => void refreshVersions()} title="刷新列表">
            <RefreshCw size={15} /> 刷新
          </button>
        }
      />
      <div className="page-body">
        <div className="version-layout">
          <div className="card" style={{ minWidth: 0 }}>
            <div className="row" style={{ padding: '14px 16px 8px', gap: 10 }}>
              <div className="dl-search" style={{ flex: 1, height: 36 }}>
                <Search size={15} />
                <input
                  className="input"
                  style={{ border: 'none', background: 'transparent', height: 34 }}
                  placeholder="搜索本机版本 / 加载器"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </div>
              <Tag>{versions.length} 个版本</Tag>
            </div>

            {loadingVersions ? (
              <div style={{ padding: 16 }}>
                {[0, 1, 2, 3].map((i) => (
                  <div className="skeleton" key={i} style={{ height: 66, marginBottom: 8 }} />
                ))}
              </div>
            ) : versionsError ? (
              <EmptyState title="读取版本列表失败" desc={versionsError}>
                <button className="btn" onClick={() => void refreshVersions()}>
                  重试
                </button>
              </EmptyState>
            ) : filteredLocal.length === 0 ? (
              <EmptyState
                icon={<Boxes size={30} />}
                title={versions.length === 0 ? '还没有安装任何版本' : '没有匹配的版本'}
                desc={versions.length === 0 ? '在右侧选择游戏版本和加载器，装好就能启动' : '换个关键词试试'}
              />
            ) : (
              <div className="version-list" style={{ padding: '0 10px 12px' }}>
                {filteredLocal.map((v) => (
                  <div
                    key={v.id}
                    className={`version-row ${v.id === selected ? 'selected' : ''}`}
                    onClick={() => select(v.id)}
                    onDoubleClick={() => void launch(v)}
                  >
                    <div className={`version-icon ${loaderClass(v.loader)}`}>{loaderShort(v.loader)}</div>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="version-name">
                        {v.id}
                        {v.broken && (
                          <span style={{ marginLeft: 8 }}>
                            <Tag color="red">损坏</Tag>
                          </span>
                        )}
                      </div>
                      <div className="version-meta">
                        MC {v.gameVersion} · {loaderLabel(v.loader)}
                        {v.loaderVersion ? ` ${v.loaderVersion}` : ''} · {v.modCount} 模组
                        {v.lastPlayed ? ` · 上次启动 ${new Date(v.lastPlayed).toLocaleDateString()}` : ''}
                      </div>
                    </div>
                    <div className="version-actions">
                      <button
                        className="icon-btn"
                        title="实例管理"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/instance/${encodeURIComponent(v.id)}`);
                        }}
                      >
                        <Boxes size={16} />
                      </button>
                      <button
                        className="icon-btn"
                        title="补全文件（完整校验）"
                        onClick={(e) => {
                          e.stopPropagation();
                          void repair(v);
                        }}
                        disabled={!!repairingId}
                      >
                        {repairingId === v.id ? <Spinner size={15} /> : <Wrench size={16} />}
                      </button>
                      <button
                        className="icon-btn"
                        title="打开目录"
                        onClick={(e) => {
                          e.stopPropagation();
                          void openFolder(v);
                        }}
                      >
                        <FolderOpen size={16} />
                      </button>
                      <button
                        className="icon-btn"
                        title="删除"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleting(v);
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                      <button
                        className="btn primary sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          void launch(v);
                        }}
                      >
                        <Play size={14} fill="currentColor" />
                        启动
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card card-pad install-form" style={{ alignSelf: 'start', position: 'sticky', top: 0 }}>
            <div className="card-title">
              <DownloadCloud size={16} /> 安装新版本
            </div>
            <div className="muted" style={{ fontSize: 12, marginTop: 6, lineHeight: 1.6 }}>
              从 Mojang 版本清单获取，自动下载依赖库与资源文件
            </div>

            <div className="field" style={{ marginTop: 14 }}>
              <div className="field-info">
                <div className="field-label">游戏版本</div>
              </div>
              <div className="field-control">
                <div className="dl-search" style={{ height: 36 }}>
                  <Search size={14} />
                  <input
                    className="input"
                    style={{ border: 'none', background: 'transparent', height: 34 }}
                    placeholder="筛选版本，如 1.21"
                    value={remoteQuery}
                    onChange={(e) => setRemoteQuery(e.target.value)}
                  />
                </div>
                {remoteError ? (
                  <div className="field-desc" style={{ color: 'var(--danger)' }}>
                    版本清单获取失败：{remoteError}
                  </div>
                ) : remote === null ? (
                  <div className="skeleton" style={{ height: 36, marginTop: 6 }} />
                ) : (
                  <select className="select" style={{ width: '100%', marginTop: 6 }} value={gameVersion} onChange={(e) => setGameVersion(e.target.value)}>
                    {filteredRemote.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.id}
                        {v.type !== 'release' ? `（${v.type}）` : ''}
                      </option>
                    ))}
                  </select>
                )}
                <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                  {remote?.find((v) => v.type === 'release') && (
                    <button
                      className="chip"
                      onClick={() => setGameVersion(remote.find((v) => v.type === 'release')!.id)}
                    >
                      最新正式版 {remote.find((v) => v.type === 'release')!.id}
                    </button>
                  )}
                  {remote?.find((v) => v.type === 'snapshot') && (
                    <button
                      className="chip"
                      onClick={() => setGameVersion(remote.find((v) => v.type === 'snapshot')!.id)}
                    >
                      最新快照
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="field">
              <div className="field-info">
                <div className="field-label">模组加载器</div>
              </div>
              <div className="field-control">
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {LOADERS.map((l) => (
                    <button
                      key={l.type}
                      className={`chip ${loader === l.type ? 'active' : ''}`}
                      onClick={() => setLoader(l.type)}
                    >
                      {l.label}
                    </button>
                  ))}
                </div>
                {loader !== 'vanilla' && (
                  <div style={{ marginTop: 8 }}>
                    {loaderVersions === null ? (
                      <div className="skeleton" style={{ height: 36 }} />
                    ) : loaderVersions.length === 0 ? (
                      <div className="field-desc">该游戏版本暂无 {loaderLabel(loader)} 安装器</div>
                    ) : (
                      <select
                        className="select"
                        style={{ width: '100%' }}
                        value={loaderVersion}
                        onChange={(e) => setLoaderVersion(e.target.value)}
                      >
                        {loaderVersions.slice(0, 80).map((lv) => (
                          <option key={lv.version} value={lv.version}>
                            {loaderLabel(loader)} {lv.version}
                            {lv.stable ? '（稳定）' : ''}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
              </div>
            </div>

            {loader === 'fabric' && (
              <div className="fabric-api-box">
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="field-label">Fabric API</div>
                    {fabricApiLoading ? (
                      <div className="field-desc">正在查找适配 Minecraft {gameVersion} 的版本…</div>
                    ) : fabricApi ? (
                      <div className="field-desc">
                        最匹配 <strong>{fabricApi.versionNumber}</strong>
                        {fabricApi.fileName ? ` · ${fabricApi.fileName}` : ''}
                      </div>
                    ) : (
                      <div className="field-desc">
                        没有找到适配 Minecraft {gameVersion} 的 Fabric API，安装时只装 Fabric。
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className={`switch ${installFabricApi ? 'on' : ''}`}
                    title="安装 Fabric 时一并安装 Fabric API"
                    aria-label="自动安装 Fabric API"
                    aria-pressed={installFabricApi}
                    disabled={!fabricApi || fabricApiLoading}
                    onClick={() => setInstallFabricApi((value) => !value)}
                  />
                </div>
              </div>
            )}

            <div className="field">
              <div className="field-info">
                <div className="field-label">版本名称</div>
                <div className="field-desc">安装后显示在版本列表与游戏目录中</div>
              </div>
              <div className="field-control">
                <input className="input" style={{ width: '100%' }} value={name} onChange={(e) => setName(e.target.value)} />
              </div>
            </div>

            <div className="kv" style={{ marginTop: 4 }}>
              <span className="muted">内存分配</span>
              <span>{settings?.memoryMB || 4096} MB</span>
            </div>
            <div className="kv">
              <span className="muted">版本隔离</span>
              <span>{settings?.versionIsolation ? '开启（独立 mods）' : '关闭（共用 .minecraft）'}</span>
            </div>

            <button
              className="btn primary lg"
              style={{ width: '100%', marginTop: 12 }}
              onClick={() => void install()}
              disabled={
                installing ||
                !gameVersion ||
                (loader !== 'vanilla' && !loaderVersion) ||
                (loader === 'fabric' && fabricApiLoading)
              }
            >
              {installing ? <Spinner size={16} /> : <DownloadCloud size={17} />}
              {installing ? '正在创建任务…' : '开始安装'}
            </button>
            <div className="field-desc" style={{ marginTop: 8, textAlign: 'center' }}>
              首次安装会下载约 100–300 MB 依赖，耐心等等
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={!!deleting}
        title={`删除版本 ${deleting?.id || ''}？`}
        sub="版本目录、模组、光影和材质都会被一起删除，且不会进入回收站。"
        confirmText="删除"
        danger
        busy={deleteBusy}
        onConfirm={() => void confirmDelete()}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}
