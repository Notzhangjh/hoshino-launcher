import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  FolderOpen,
  Layers,
  Package,
  Play,
  Search,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { useLaunchScreen } from '../state/LaunchScreen';
import { useTaskCenter } from '../state/TaskCenter';
import { launcherApi } from '../services';
import { formatBytes, formatDate, api } from '../api';
import { navigate } from '../router';
import { ConfirmDialog, EmptyState, PageHeader, Spinner, Tag } from '../components/ui';
import { loaderClass, loaderLabel, loaderShort } from '../format';
import type { InstanceContent, LocalContentEntry, LocalVersion } from '@shared/types';

type InstanceTab = 'mods' | 'resourcePacks' | 'shaderPacks';

const TABS: { key: InstanceTab; label: string; sub: string; icon: typeof Package }[] = [
  { key: 'mods', label: '模组', sub: 'mods', icon: Package },
  { key: 'resourcePacks', label: '材质包', sub: 'resourcepacks', icon: Layers },
  { key: 'shaderPacks', label: '光影', sub: 'shaderpacks', icon: Sparkles },
];

const EMPTY: InstanceContent = { mods: [], resourcePacks: [], shaderPacks: [] };

export default function Instance({ id }: { id?: string }) {
  if (!id) return <InstancePicker />;
  return <InstanceDetail key={id} id={id} />;
}

function InstancePicker() {
  const { versions, loadingVersions, versionsError, system } = useApp();
  const { toast } = useTaskCenter();
  const [keyword, setKeyword] = useState('');

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return versions;
    return versions.filter(
      (v) => v.id.toLowerCase().includes(kw) || v.gameVersion.toLowerCase().includes(kw)
    );
  }, [versions, keyword]);

  return (
    <div className="page">
      <PageHeader
        title="实例管理"
        sub="每个游戏版本就是一个实例，模组和光影都装在各自的文件夹里"
        actions={
          <button
            className="btn ghost"
            onClick={() => {
              if (!system?.gameDir) return;
              void api
                .post('/system/open-folder', { path: system.gameDir })
                .catch((e) => toast(e instanceof Error ? e.message : '打不开目录', 'error'));
            }}
            title="打开整个游戏目录"
          >
            <FolderOpen size={15} /> 游戏目录
          </button>
        }
      />

      <div className="page-body">
        <div className="instance-toolbar">
          <div className="dl-search" style={{ maxWidth: 340 }}>
            <Search size={16} className="muted" />
            <input
              placeholder="按版本号搜索实例"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </div>
          <span className="grow" />
          <span className="muted" style={{ fontSize: 11.5 }}>
            {system?.gameDir}
          </span>
        </div>

        {loadingVersions && versions.length === 0 ? (
          <div className="project-grid">
            {[0, 1, 2, 3].map((i) => (
              <div className="skeleton skeleton-card" key={i} />
            ))}
          </div>
        ) : versionsError ? (
          <div className="card card-pad">
            <div className="page-section-title" style={{ color: 'var(--danger)' }}>
              <AlertCircle size={16} /> 没能读到实例列表
            </div>
            <div className="muted-line">{versionsError}</div>
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Package size={28} />}
            title={keyword ? `没有匹配「${keyword}」的实例` : '还没有装过游戏版本'}
            desc={keyword ? '换个关键词试试，或者清空搜索看看全部实例' : '去「游戏版本」页装一个，模组和光影就能装进来了'}
          >
            {!keyword && (
              <button className="btn primary" onClick={() => navigate('/versions')}>
                去装一个版本
              </button>
            )}
          </EmptyState>
        ) : (
          <div className="instance-grid">
            {filtered.map((v) => (
              <div
                key={v.id}
                className={`instance-card ${v.broken ? 'broken' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => navigate(`/instance/${encodeURIComponent(v.id)}`)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    navigate(`/instance/${encodeURIComponent(v.id)}`);
                  }
                }}
              >
                <div className={`version-icon sm ${loaderClass(v.loader)}`}>
                  {v.id.slice(0, 1).toUpperCase()}
                </div>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="file-name" style={{ fontSize: 13.5 }}>
                    {v.id}
                  </div>
                  <div className="file-sub">
                    MC {v.gameVersion} · {loaderLabel(v.loader)}
                    {v.broken ? ' · 文件不完整' : ''}
                  </div>
                  <div className="instance-stats">
                    <span>
                      <Package size={11} /> {v.modCount}
                    </span>
                    <span>
                      <Layers size={11} /> {v.resourcePackCount}
                    </span>
                    <span>
                      <Sparkles size={11} /> {v.shaderPackCount}
                    </span>
                    {typeof v.totalSizeBytes === 'number' && v.totalSizeBytes > 0 && (
                      <span className="muted">{formatBytes(v.totalSizeBytes)}</span>
                    )}
                  </div>
                </div>
                <Tag color={v.type === 'release' ? 'green' : 'neutral'}>{v.type}</Tag>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function InstanceDetail({ id }: { id: string }) {
  const { versions, loadingVersions, refreshVersions } = useApp();
  const { toast } = useTaskCenter();
  const { start } = useLaunchScreen();

  const version: LocalVersion | undefined = versions.find((v) => v.id === id);

  const [tab, setTab] = useState<InstanceTab>('mods');
  const [content, setContent] = useState<InstanceContent>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyFile, setBusyFile] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ entry: LocalContentEntry; kind: InstanceTab } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await launcherApi.instanceContent(id);
      setContent({ ...EMPTY, ...res });
    } catch (e) {
      setContent(EMPTY);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const list = content[tab] || [];
  const enabledCount = list.filter((f) => f.enabled).length;
  const tabMeta = TABS.find((t) => t.key === tab)!;

  async function toggle(entry: LocalContentEntry) {
    if (busyFile) return;
    setBusyFile(entry.fileName);
    try {
      const res = await launcherApi.toggleContent(id, entry.fileName);
      setContent((prev) => ({
        ...prev,
        [tab]: prev[tab].map((f) => (f.fileName === entry.fileName ? { ...f, enabled: res.enabled } : f)),
      }));
      toast(res.enabled ? '已启用' : '已停用', 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : '切换失败', 'error');
    } finally {
      setBusyFile(null);
    }
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    const { entry } = pendingDelete;
    setDeleting(true);
    try {
      await launcherApi.deleteContentFile(id, entry.fileName);
      setContent((prev) => ({
        ...prev,
        [pendingDelete.kind]: prev[pendingDelete.kind].filter((f) => f.fileName !== entry.fileName),
      }));
      toast('已删除', 'success');
      setPendingDelete(null);
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败', 'error');
    } finally {
      setDeleting(false);
    }
  }

  async function openFolder() {
    setOpening(true);
    try {
      await launcherApi.openInstanceFolder(id, tabMeta.sub);
    } catch (e) {
      toast(e instanceof Error ? e.message : '打不开目录', 'error');
    } finally {
      setOpening(false);
    }
  }

  async function launch() {
    if (!version) return;
    await start(version);
  }

  async function repairFiles() {
    if (!version || repairing) return;
    setRepairing(true);
    try {
      await launcherApi.repairVersion(version.id, true);
      toast(`正在补全 ${version.id} 的文件，进度见右下角`, 'info');
    } catch (e) {
      toast(e instanceof Error ? e.message : '补全失败', 'error');
    } finally {
      setRepairing(false);
    }
  }

  if (!version) {
    return (
      <div className="page">
        <PageHeader
          title={id}
          sub="实例管理"
          actions={
            <button className="btn ghost" onClick={() => navigate('/instance')}>
              <ArrowLeft size={15} /> 返回列表
            </button>
          }
        />
        <div className="page-body">
          {loadingVersions ? (
            <div className="card card-pad">
              <Spinner size={18} /> <span className="muted-line">正在读取实例…</span>
            </div>
          ) : (
            <EmptyState
              icon={<AlertCircle size={28} />}
              title="找不到这个实例"
              desc="它可能已经被删除，或者游戏目录换过了。"
            >
              <button className="btn primary" onClick={() => void refreshVersions().then(() => navigate('/instance'))}>
                刷新一下
              </button>
            </EmptyState>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="instance-hero">
        <div className={`version-icon ${loaderClass(version.loader)}`}>{loaderShort(version.loader)}</div>
        <div className="instance-hero-main">
          <div className="instance-name">
            <button className="icon-btn" title="返回实例列表" onClick={() => navigate('/instance')}>
              <ArrowLeft size={16} />
            </button>
            {version.id}
            {version.broken && <Tag color="red">文件不完整</Tag>}
          </div>
          <div className="instance-meta">
            <span>MC {version.gameVersion}</span>
            <span className="dot-sep" />
            <span>{loaderLabel(version.loader)}</span>
            {version.loaderVersion && (
              <>
                <span className="dot-sep" />
                <span>加载器 {version.loaderVersion}</span>
              </>
            )}
            {version.lastPlayed && (
              <>
                <span className="dot-sep" />
                <span>上次游玩 {formatDate(version.lastPlayed)}</span>
              </>
            )}
          </div>
          <div className="instance-counts">
            <span>
              <Package size={13} /> 模组 <b>{version.modCount}</b>
            </span>
            <span>
              <Layers size={13} /> 材质 <b>{version.resourcePackCount}</b>
            </span>
            <span>
              <Sparkles size={13} /> 光影 <b>{version.shaderPackCount}</b>
            </span>
            {typeof version.totalSizeBytes === 'number' && version.totalSizeBytes > 0 && (
              <span className="muted">占用 {formatBytes(version.totalSizeBytes)}</span>
            )}
          </div>
        </div>
        <div className="instance-actions">
          <button className="btn" onClick={() => void repairFiles()} disabled={repairing}>
            {repairing ? <Spinner size={14} /> : <Wrench size={15} />}
            补全文件
          </button>
          <button
            className="btn"
            onClick={() => {
              void launcherApi.openInstanceFolder(id, '').catch((e) => toast(e instanceof Error ? e.message : '打不开目录', 'error'));
            }}
          >
            <FolderOpen size={15} /> 打开目录
          </button>
          <button className="btn primary" onClick={() => void launch()} disabled={!!version.broken}>
            <Play size={15} />
            启动
          </button>
        </div>
      </div>

      <div className="page-body">
        <div className="tabbar">
          {TABS.map((t) => (
            <button
              key={t.key}
              className={`tab ${tab === t.key ? 'active' : ''}`}
              onClick={() => {
                setTab(t.key);
                setPendingDelete(null);
              }}
            >
              <t.icon size={14} />
              {t.label}
              <span className="tab-count">{content[t.key]?.length ?? 0}</span>
            </button>
          ))}
          <span className="grow" />
          <button className="btn ghost sm" onClick={() => void openFolder()} disabled={opening}>
            {opening ? <Spinner size={13} /> : <FolderOpen size={13} />} 打开{tabMeta.label}目录
          </button>
          <button className="btn ghost sm" onClick={() => void load()} disabled={loading}>
            {loading ? <Spinner size={13} /> : <Search size={13} />} 刷新
          </button>
        </div>

        <div className="content-list">
          {loading ? (
            <div className="stack">
              {[0, 1, 2].map((i) => (
                <div key={i} className="skeleton" style={{ height: 54, borderRadius: 10 }} />
              ))}
            </div>
          ) : error ? (
            <div className="card card-pad">
              <div className="page-section-title" style={{ color: 'var(--danger)' }}>
                <AlertCircle size={15} /> 没能读到{tabMeta.label}列表
              </div>
              <div className="muted-line">{error}</div>
              <button className="btn sm" style={{ marginTop: 12 }} onClick={() => void load()}>
                重试
              </button>
            </div>
          ) : list.length === 0 ? (
            <EmptyState
              icon={<tabMeta.icon size={28} />}
              title={`这个实例还没有${tabMeta.label}`}
              desc={`去下载中心挑点喜欢的${tabMeta.label}，装好就会出现在这里`}
            >
              <button
                className="btn primary"
                onClick={() => navigate(`/downloads?tab=${tab === 'mods' ? 'mod' : tab === 'resourcePacks' ? 'resourcepack' : 'shader'}`)}
              >
                去下载
              </button>
            </EmptyState>
          ) : (
            list.map((entry) => {
              const busy = busyFile === entry.fileName;
              return (
                <div key={entry.fileName} className={`content-row ${entry.enabled ? '' : 'disabled'}`}>
                  {entry.iconUrl ? (
                    <img className="file-icon" src={entry.iconUrl} alt="" loading="lazy" />
                  ) : (
                    <div className="file-icon-fallback">
                      <tabMeta.icon size={15} />
                    </div>
                  )}
                  <div className="file-main">
                    <div className="file-name">{entry.title || entry.fileName}</div>
                    <div className="file-sub">
                      {entry.fileName}
                      {entry.version ? ` · ${entry.version}` : ''}
                      {entry.source ? ` · ${entry.source}` : ''}
                      {typeof entry.size === 'number' ? ` · ${formatBytes(entry.size)}` : ''}
                    </div>
                  </div>
                  <button
                    className={`switch ${entry.enabled ? 'on' : ''}`}
                    title={entry.enabled ? '点击停用' : '点击启用'}
                    disabled={busy}
                    onClick={() => void toggle(entry)}
                  />
                  <button
                    className="icon-btn danger"
                    title="删除"
                    disabled={busy}
                    onClick={() => setPendingDelete({ entry, kind: tab })}
                  >
                    {busy ? <Spinner size={14} /> : <Trash2 size={14} />}
                  </button>
                </div>
              );
            })
          )}
          {!loading && !error && list.length > 0 && (
            <div className="muted" style={{ fontSize: 11.5, padding: '6px 2px' }}>
              共 {list.length} 个 · 已启用 {enabledCount} 个
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={!!pendingDelete}
        title="删除这个文件？"
        sub={pendingDelete ? `${pendingDelete.entry.title || pendingDelete.entry.fileName} 会被从硬盘删掉，不能撤销。` : ''}
        confirmText="删除"
        danger
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}
