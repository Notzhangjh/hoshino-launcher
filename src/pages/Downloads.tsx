import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Boxes,
  Check,
  Download as DownloadIcon,
  ExternalLink,
  KeyRound,
  Layers,
  Package,
  Search,
  Sparkles,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { useTaskCenter } from '../state/TaskCenter';
import { launcherApi } from '../services';
import { ApiError, api, formatDate, formatNumber } from '../api';
import { navigate } from '../router';
import { EmptyState, PageHeader, Spinner, Tag } from '../components/ui';
import { CurseForgeConnect } from '../components/CurseForgeConnect';
import { loaderLabel } from '../format';
import type {
  ContentProject,
  ContentProjectDetail,
  ContentSearchQuery,
  ContentSource,
  ContentType,
  ContentVersion,
  LocalVersion,
} from '@shared/types';

const PAGE_SIZE = 20;

const CONTENT_TABS: { key: ContentType; label: string; icon: LucideIcon; empty: string }[] = [
  { key: 'mod', label: '模组', icon: Package, empty: '试试更短的关键词，或者换一个来源' },
  { key: 'shader', label: '光影', icon: Sparkles, empty: '换个关键词，或把游戏版本筛选放宽' },
  { key: 'resourcepack', label: '材质包', icon: Layers, empty: '换个关键词，或把游戏版本筛选放宽' },
  { key: 'modpack', label: '整合包', icon: Boxes, empty: '换个关键词，或者去 CurseForge 看看' },
];

const SOURCES: { key: ContentSource; label: string; hint: string }[] = [
  { key: 'modrinth', label: 'Modrinth', hint: '开源社区，版本信息最完整' },
  { key: 'curseforge', label: 'CurseForge', hint: '连接 CurseForge 后可搜索；也可直接粘贴项目链接' },
  { key: 'mcmod', label: 'MC百科', hint: '桥接项目可直接安装，其余项目跳到 MC百科 下载页' },
];

const SORTS: { key: NonNullable<ContentSearchQuery['sort']>; label: string }[] = [
  { key: 'relevance', label: '相关度' },
  { key: 'downloads', label: '下载量' },
  { key: 'updated', label: '最近更新' },
];

const LOADER_FILTERS = ['fabric', 'forge', 'neoforge', 'quilt'];

const COMMON_VERSIONS = ['1.21.4', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.2', '1.18.2', '1.16.5', '1.12.2'];

const SOURCE_LABEL: Record<string, string> = { modrinth: 'Modrinth', curseforge: 'CurseForge', mcmod: 'MC百科' };

function sourceTagColor(source: string): 'green' | 'orange' | 'neutral' {
  if (source === 'curseforge') return 'orange';
  if (source === 'mcmod') return 'green';
  return 'neutral';
}

/**
 * 后端不同来源对 gameVersions / loaders 的序列化不一致：
 * Modrinth 搜索返回空格分隔的字符串，项目详情返回数组。这里统一成数组，
 * 页面里就可以放心 slice/join。
 */
function toList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v)).filter(Boolean);
  if (typeof value === 'string') return value.split(/[\s,]+/).filter(Boolean);
  return [];
}

function normalizeProject(project: ContentProject): ContentProject {
  const raw = project as unknown as { gameVersions?: unknown; loaders?: unknown };
  return {
    ...project,
    gameVersions: toList(raw.gameVersions),
    loaders: toList(raw.loaders),
  };
}

function normalizeDetail(detail: ContentProjectDetail): ContentProjectDetail {
  return { ...normalizeProject(detail), versions: detail.versions ?? [] };
}

function versionMatches(version: ContentVersion, instance: LocalVersion): boolean {
  if (instance.gameVersion && !(version.gameVersions ?? []).includes(instance.gameVersion)) return false;
  const target = String(instance.loader || '').toLowerCase();
  if (!target) return true;
  const loaders = (version.loaders ?? []).map((l) => String(l).toLowerCase());
  if (loaders.length === 0) return true;
  if (target === 'vanilla') return false;
  if (target === 'quilt') return loaders.includes('quilt') || loaders.includes('fabric');
  return loaders.includes(target);
}

function pickBestVersion(versionList: ContentVersion[], instance?: LocalVersion): ContentVersion | undefined {
  if (!instance) return versionList[0];
  return versionList.find((v) => versionMatches(v, instance)) ?? versionList[0];
}

export default function Downloads({ tab }: { tab?: string | null }) {
  const { versions, settings } = useApp();
  const { toast } = useTaskCenter();

  const activeTab: ContentType | 'version' = useMemo(() => {
    if (tab === 'version') return 'version';
    const hit = CONTENT_TABS.find((t) => t.key === tab);
    return hit ? hit.key : 'mod';
  }, [tab]);

  const activeTabMeta = CONTENT_TABS.find((t) => t.key === activeTab);

  const [source, setSource] = useState<ContentSource>('modrinth');
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [gameVersion, setGameVersion] = useState('');
  const [loader, setLoader] = useState('');
  const [sort, setSort] = useState<NonNullable<ContentSearchQuery['sort']>>('relevance');
  const [nonce, setNonce] = useState(0);

  const [hits, setHits] = useState<ContentProject[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<{ message: string; status?: number } | null>(null);
  const [cfOpen, setCfOpen] = useState(false);

  // Detail drawer
  const [active, setActive] = useState<ContentProject | null>(null);
  const [detail, setDetail] = useState<ContentProjectDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [pickedVersion, setPickedVersion] = useState('');
  const [showAllVersions, setShowAllVersions] = useState(false);
  const [targetInstance, setTargetInstance] = useState('');
  const [installing, setInstalling] = useState(false);
  const [importing, setImporting] = useState(false);

  const searchSeq = useRef(0);
  const detailSeq = useRef(0);
  const packInputRef = useRef<HTMLInputElement>(null);

  const gameVersions = useMemo(() => {
    const set = new Set<string>(COMMON_VERSIONS);
    for (const v of versions) if (v.gameVersion) set.add(v.gameVersion);
    return Array.from(set).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  }, [versions]);

  useEffect(() => {
    if (versions.length === 0) return;
    setTargetInstance((prev) => (versions.some((v) => v.id === prev) ? prev : versions[0].id));
  }, [versions]);

  const targetVersion = useMemo(
    () => versions.find((v) => v.id === targetInstance),
    [versions, targetInstance],
  );

  const orderedVersions = useMemo(() => {
    const list = detail?.versions ?? [];
    if (!targetVersion) return list;
    return [...list].sort(
      (a, b) => Number(versionMatches(b, targetVersion)) - Number(versionMatches(a, targetVersion)),
    );
  }, [detail, targetVersion]);

  const matchedCount = targetVersion
    ? orderedVersions.filter((v) => versionMatches(v, targetVersion)).length
    : 0;
  const picked = orderedVersions.find((v) => v.id === pickedVersion);
  const pickedExternal = picked?.externalUrl || '';
  const mcmodDownloadPage = detail?.source === 'mcmod' ? detail.downloadUrl : '';

  // 当前实例变化时，自动改选最匹配的文件。
  useEffect(() => {
    if (!detail) return;
    const best = pickBestVersion(detail.versions, targetVersion);
    if (best) setPickedVersion(best.id);
  }, [targetInstance]);

  // Switching tab/source keeps the filters but drops a loader filter that no longer applies.
  useEffect(() => {
    if (activeTab !== 'mod') setLoader('');
  }, [activeTab]);

  const runSearch = useCallback(
    async (offset: number, append: boolean) => {
      if (activeTab === 'version') return;
      const seq = ++searchSeq.current;
      if (append) setLoadingMore(true);
      else {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await launcherApi.searchContent({
          source,
          type: activeTab,
          query: submitted,
          gameVersion: gameVersion || undefined,
          loader: activeTab === 'mod' && loader ? loader : undefined,
          offset,
          limit: PAGE_SIZE,
          sort,
        });
        if (seq !== searchSeq.current) return;
        const payload = res as typeof res & { error?: string };
        if (payload.error) {
          if (!append) {
            setHits([]);
            setTotal(0);
            setError({ message: payload.error });
          }
          return;
        }
        const nextHits = (res.hits || []).map(normalizeProject);
        setHits((prev) => (append ? [...prev, ...nextHits] : nextHits));
        setTotal(res.total || 0);
      } catch (e) {
        if (seq !== searchSeq.current) return;
        if (!append) {
          setHits([]);
          setTotal(0);
        }
        setError({
          message: e instanceof Error ? e.message : String(e),
          status: e instanceof ApiError ? e.status : undefined,
        });
      } finally {
        if (seq === searchSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [activeTab, source, submitted, gameVersion, loader, sort]
  );

  useEffect(() => {
    void runSearch(0, false);
  }, [runSearch, nonce]);

  function submitSearch(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(query.trim());
    setNonce((n) => n + 1);
  }

  async function openProject(project: ContentProject) {
    const seq = ++detailSeq.current;
    setActive(normalizeProject(project));
    setDetail(null);
    setDetailError('');
    setPickedVersion('');
    setShowAllVersions(false);
    setDetailLoading(true);
    try {
      const d = await launcherApi.contentProject(project.source, project.id, {
        gameVersion: targetVersion?.gameVersion || undefined,
        loader: project.type === 'mod' ? targetVersion?.loader || undefined : undefined,
      });
      if (seq !== detailSeq.current) return;
      const normalized = normalizeDetail(d);
      setDetail(normalized);
      setPickedVersion(pickBestVersion(normalized.versions, versions.find((v) => v.id === targetInstance))?.id || '');
      setActive(normalized);
    } catch (e) {
      if (seq !== detailSeq.current) return;
      setDetailError(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === detailSeq.current) setDetailLoading(false);
    }
  }

  function closeDrawer() {
    detailSeq.current++;
    setActive(null);
    setDetail(null);
    setDetailError('');
  }

  async function install() {
    if (!detail || installing) return;
    const version = detail.versions?.find((v) => v.id === pickedVersion) || detail.versions?.[0];
    if (version?.externalUrl) {
      window.open(version.externalUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    if (!targetInstance) {
      toast('还没有可安装的实例，先去装一个游戏版本', 'error');
      return;
    }
    setInstalling(true);
    try {
      await launcherApi.installContent({
        source: detail.source,
        projectId: detail.id,
        versionId: version?.id,
        instanceId: targetInstance,
        type: detail.type,
      });
      toast(`已把「${detail.title}」加入安装队列`, 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : '安装失败', 'error');
    } finally {
      setInstalling(false);
    }
  }

  async function importPack(file: File) {
    if (!file.size) {
      toast('这个文件是空的', 'error');
      return;
    }
    if (file.size > 768 * 1024 * 1024) {
      toast('整合包超过 768 MB，先解压去掉多余文件再导入', 'error');
      return;
    }
    setImporting(true);
    try {
      const res = await api.upload<{ taskId: string; fileName: string }>('/content/import', file, {
        name: file.name,
      });
      toast(`已开始导入「${res.fileName}」，装好会出现在「游戏版本」里`, 'success');
      navigate('/versions');
    } catch (e) {
      toast(e instanceof Error ? e.message : '导入失败', 'error');
    } finally {
      setImporting(false);
      if (packInputRef.current) packInputRef.current.value = '';
    }
  }

  const visible = activeTab === 'version' ? null : hits;
  const currentLabel = activeTabMeta?.label || '内容';
  const hasCfKey = !!settings?.cfApiKey?.trim();

  return (
    <div className="page">
      <PageHeader
        title="下载中心"
        sub={`从 Modrinth、CurseForge 和 MC百科 找${currentLabel}`}
        actions={
          activeTab === 'version' ? null : (
            <div className="row gap-8">
              {activeTab === 'modpack' && (
                <button
                  className="btn"
                  onClick={() => packInputRef.current?.click()}
                  disabled={importing}
                  title="导入 .mrpack 或 CurseForge 整合包 zip"
                >
                  {importing ? <Spinner size={15} /> : <DownloadIcon size={15} />}
                  {importing ? '导入中…' : '导入整合包'}
                </button>
              )}
              <button className="btn ghost" onClick={() => setNonce((n) => n + 1)} title="重新搜索">
                <Search size={15} /> 刷新结果
              </button>
            </div>
          )
        }
      />

      <div className="page-body">
        <div className="dl-tabs" style={{ marginBottom: 14 }}>
          {CONTENT_TABS.map((t) => (
            <button
              key={t.key}
              className={`dl-tab ${activeTab === t.key ? 'active' : ''}`}
              onClick={() => navigate(`/downloads?tab=${t.key}`)}
            >
              <t.icon size={15} />
              {t.label}
            </button>
          ))}
        </div>

        {activeTab === 'version' ? (
          <div className="card card-pad">
            <div className="row gap-14" style={{ alignItems: 'flex-start' }}>
              <div className="quick-icon" style={{ width: 46, height: 46, borderRadius: 13 }}>
                <Boxes size={22} />
              </div>
              <div className="grow">
                <div className="card-title" style={{ fontSize: 15 }}>
                  游戏版本在「游戏版本」页安装
                </div>
                <div className="muted-line" style={{ marginTop: 6, maxWidth: 520 }}>
                  原版、Fabric、Forge、NeoForge 都可以在那里挑版本，装好会自动出现在实例列表里。
                </div>
                <button className="btn primary" style={{ marginTop: 14 }} onClick={() => navigate('/versions')}>
                  去游戏版本页 <ArrowRight size={15} />
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="dl-toolbar" style={{ marginBottom: 8 }}>
              <form className="dl-search" onSubmit={submitSearch}>
                <Search size={16} className="muted" />
                <input
                  placeholder={
                    source === 'curseforge'
                      ? '搜索 CurseForge，或粘贴项目链接 / slug'
                      : `搜索${currentLabel}名，回车搜索`
                  }
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 26, height: 26 }}
                    title="清空"
                    onClick={() => {
                      setQuery('');
                      setSubmitted('');
                      setNonce((n) => n + 1);
                    }}
                  >
                    <X size={14} />
                  </button>
                )}
              </form>
              <button className="btn primary" onClick={submitSearch} disabled={loading}>
                {loading ? <Spinner size={15} /> : <Search size={15} />} 搜索
              </button>
              {source === 'curseforge' && (
                <button
                  className={`btn ${hasCfKey ? 'ghost' : 'primary'}`}
                  onClick={() => setCfOpen(true)}
                  title={hasCfKey ? 'CurseForge API Key 已配置，点击验证或更换' : '连接 CurseForge 后搜索官方接口'}
                >
                  <KeyRound size={14} /> {hasCfKey ? 'CurseForge 已配置' : '连接 CurseForge'}
                </button>
              )}
            </div>

            <div className="dl-filters">
              <div className="source-tabs">
                {SOURCES.map((s) => (
                  <button
                    key={s.key}
                    className={`source-tab ${source === s.key ? 'active' : ''}`}
                    title={s.hint}
                    onClick={() => setSource(s.key)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              <select
                className="select dl-filter-select"
                value={gameVersion}
                onChange={(e) => setGameVersion(e.target.value)}
                title="游戏版本"
              >
                <option value="">全部游戏版本</option>
                {gameVersions.map((v) => (
                  <option key={v} value={v}>
                    MC {v}
                  </option>
                ))}
              </select>

              {activeTab === 'mod' && (
                <select
                  className="select dl-filter-select"
                  value={loader}
                  onChange={(e) => setLoader(e.target.value)}
                  title="加载器"
                >
                  <option value="">全部加载器</option>
                  {LOADER_FILTERS.map((l) => (
                    <option key={l} value={l}>
                      {loaderLabel(l)}
                    </option>
                  ))}
                </select>
              )}

              <select
                className="select dl-filter-select"
                value={sort}
                onChange={(e) => setSort(e.target.value as NonNullable<ContentSearchQuery['sort']>)}
                title="排序"
              >
                {SORTS.map((s) => (
                  <option key={s.key} value={s.key}>
                    按{s.label}
                  </option>
                ))}
              </select>

              <span className="grow" />
              {!loading && !error && total > 0 && (
                <span className="muted" style={{ fontSize: 11.5 }}>
                  共 {formatNumber(total)} 个结果
                </span>
              )}
            </div>

            {loading ? (
              <div className="project-grid">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div className="skeleton skeleton-card" key={i} />
                ))}
              </div>
            ) : error ? (
              <div className="card card-pad">
                <div className="page-section-title" style={{ color: 'var(--danger)' }}>
                  <AlertCircle size={16} /> 没能加载内容
                </div>
                <div className="muted-line" style={{ wordBreak: 'break-word' }}>
                  {error.message}
                </div>
                {error.status === 501 && (
                  <div className="muted-line" style={{ marginTop: 8 }}>
                    内容接口还在接入中，等后端准备好再回来看看。
                  </div>
                )}
                {source === 'curseforge' && (
                  <div className="muted-line" style={{ marginTop: 8 }}>
                    {hasCfKey
                      ? 'CurseForge API Key 已配置。如果仍然失败，可以检查 Key 是否有效，或直接粘贴项目链接下载。'
                      : '连接 CurseForge 后就能搜索官方目录；也可以不连接，直接把 CurseForge 项目链接或 slug 粘贴到搜索框。'}
                  </div>
                )}
                <div className="row gap-8" style={{ marginTop: 14, flexWrap: 'wrap' }}>
                  <button className="btn" onClick={() => setNonce((n) => n + 1)}>
                    重试
                  </button>
                  {source === 'curseforge' && (
                    <button className="btn primary" onClick={() => setCfOpen(true)}>
                      <KeyRound size={14} /> {hasCfKey ? '验证 CurseForge 连接' : '连接 CurseForge'}
                    </button>
                  )}
                </div>
              </div>
            ) : hits.length === 0 ? (
              <EmptyState
                icon={<Search size={28} />}
                title={submitted ? `没有找到「${submitted}」` : '输入关键词，找点喜欢的内容'}
                desc={
                  submitted
                    ? activeTabMeta?.empty
                    : `在 Modrinth / CurseForge / MC百科 里搜${currentLabel}，也可以留空浏览热门`
                }
              />
            ) : (
              <>
                <div className="project-grid">
                  {visible!.map((p) => (
                    <div
                      key={`${p.source}-${p.id}`}
                      className="project-card"
                      role="button"
                      tabIndex={0}
                      onClick={() => void openProject(p)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void openProject(p);
                        }
                      }}
                    >
                      {p.iconUrl ? (
                        <img className="project-icon" src={p.iconUrl} alt="" loading="lazy" />
                      ) : (
                        <div className="project-icon-fallback">{(p.title || '?').slice(0, 1)}</div>
                      )}
                      <div className="project-main">
                        <div className="project-title">
                          <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {p.title}
                          </span>
                          <Tag color={sourceTagColor(p.source)}>{SOURCE_LABEL[p.source] || p.source}</Tag>
                        </div>
                        <div className="muted" style={{ fontSize: 11 }}>
                          {p.author ? `by ${p.author}` : '作者未知'}
                        </div>
                        <div className="project-desc">{p.description || '还没有简介'}</div>
                        <div className="project-foot">
                          <span className="dl-num">
                            <DownloadIcon size={12} />
                            {formatNumber(p.downloads)}
                          </span>
                          {p.gameVersions?.length > 0 && (
                            <span className="ellipsis" style={{ fontSize: 10.5, maxWidth: 150 }}>
                              {p.gameVersions.slice(0, 2).join(' / ')}
                              {p.gameVersions.length > 2 ? ' …' : ''}
                            </span>
                          )}
                          {p.loaders?.length > 0 && <Tag>{p.loaders.slice(0, 2).map((l) => loaderLabel(l)).join(' ')}</Tag>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="load-more">
                  {hits.length < total ? (
                    <button
                      className="btn"
                      style={{ minWidth: 170 }}
                      disabled={loadingMore}
                      onClick={() => void runSearch(hits.length, true)}
                    >
                      {loadingMore ? <Spinner size={15} /> : null}
                      {loadingMore ? '正在加载…' : `加载更多（还有 ${formatNumber(total - hits.length)} 个）`}
                    </button>
                  ) : (
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      已经到底啦 · 共 {formatNumber(hits.length)} 个结果
                    </span>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>

      {active && (
        <div
          className="drawer-mask"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeDrawer();
          }}
        >
          <div className="drawer" role="dialog" aria-modal="true">
            <div className="drawer-head">
              {active.iconUrl ? (
                <img className="project-icon" src={active.iconUrl} alt="" />
              ) : (
                <div className="project-icon-fallback">{(active.title || '?').slice(0, 1)}</div>
              )}
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="project-title" style={{ fontSize: 16 }}>
                  {detail?.title || active.title}
                </div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                  {(() => {
                    const authorName = detail?.author || active.author || '';
                    const isSourceName = ['modrinth', 'curseforge'].includes(authorName.toLowerCase());
                    return (
                      <>
                        {isSourceName ? '来源' : `${authorName || '作者未知'} · `}
                        <Tag color={sourceTagColor(active.source)}>{SOURCE_LABEL[active.source] || active.source}</Tag>
                      </>
                    );
                  })()}
                </div>
                <div className="project-foot" style={{ marginTop: 6 }}>
                  <span className="dl-num">
                    <DownloadIcon size={12} /> {formatNumber(detail?.downloads ?? active.downloads)}
                  </span>
                  {active.updatedAt && <span>更新于 {formatDate(active.updatedAt)}</span>}
                </div>
              </div>
              <button className="icon-btn" onClick={closeDrawer} title="关闭">
                <X size={17} />
              </button>
            </div>

            <div className="drawer-body">
              {detailLoading ? (
                <div className="stack">
                  <div className="skeleton" style={{ height: 14 }} />
                  <div className="skeleton" style={{ height: 14, width: '85%' }} />
                  <div className="skeleton" style={{ height: 120, marginTop: 10 }} />
                </div>
              ) : detailError ? (
                <div className="card card-pad">
                  <div className="page-section-title" style={{ color: 'var(--danger)' }}>
                    <AlertCircle size={15} /> 详情加载失败
                  </div>
                  <div className="muted-line">{detailError}</div>
                  <button className="btn sm" style={{ marginTop: 12 }} onClick={() => void openProject(active)}>
                    重试
                  </button>
                </div>
              ) : detail ? (
                <>
                  <div className="muted-line" style={{ marginBottom: 14 }}>
                    {detail.description || '这个项目还没有写简介。'}
                  </div>

                  <div className="row wrap gap-4" style={{ marginBottom: 16 }}>
                    {detail.gameVersions?.slice(0, 6).map((v) => (
                      <span className="tag neutral" key={v}>
                        {v}
                      </span>
                    ))}
                    {detail.loaders?.slice(0, 4).map((l) => (
                      <Tag key={l}>{loaderLabel(l)}</Tag>
                    ))}
                  </div>

                  <div className="page-section-title">
                    <DownloadIcon size={15} /> 可安装版本
                  </div>
                  {mcmodDownloadPage && (
                    <div className="muted-line" style={{ marginBottom: 10 }}>
                      MC百科下载页需要图片验证码；有 Modrinth/CurseForge 桥接的版本可直接安装，其余版本会打开 MC百科下载页。
                    </div>
                  )}
                  {targetVersion && (
                    <div className="muted-line" style={{ marginBottom: 10 }}>
                      {matchedCount > 0
                        ? `已把 ${matchedCount} 个匹配 ${targetVersion.id}（${targetVersion.gameVersion}${
                            targetVersion.loader && targetVersion.loader !== 'vanilla' ? ' · ' + loaderLabel(targetVersion.loader) : ''
                          }）的文件排在前面。`
                        : `没有找到匹配 ${targetVersion.id} 的文件，下面按更新时间列出全部版本。`}
                    </div>
                  )}
                  {detail.versions?.length ? (
                    <>
                    <div className="drawer-list">
                      {(showAllVersions ? orderedVersions : orderedVersions.slice(0, 40)).map((v) => (
                        <button
                          key={v.id}
                          className={`version-pick ${pickedVersion === v.id ? 'selected' : ''}`}
                          style={{ width: '100%', textAlign: 'left' }}
                          onClick={() => setPickedVersion(v.id)}
                        >
                          <div className="grow" style={{ minWidth: 0 }}>
                            <div className="file-name">{v.versionNumber || v.name}</div>
                            <div className="file-sub">
                              {v.gameVersions?.slice(0, 3).join(' / ') || '通用'}
                              {v.loaders?.length ? ` · ${v.loaders.slice(0, 2).map((l) => loaderLabel(l)).join(' ')}` : ''}
                              {v.datePublished ? ` · ${formatDate(v.datePublished)}` : ''}
                              {v.downloads ? ` · ${formatNumber(v.downloads)} 次` : ''}
                            </div>
                          </div>
                          {targetVersion && versionMatches(v, targetVersion) && <Tag color="green">匹配</Tag>}
                          {v.externalUrl && <Tag>外部下载</Tag>}
                          {pickedVersion === v.id && <Check size={16} color="var(--accent)" />}
                        </button>
                      ))}
                    </div>
                    {orderedVersions.length > 40 && !showAllVersions && (
                      <button
                        className="btn sm"
                        style={{ width: '100%', marginTop: 8 }}
                        onClick={() => setShowAllVersions(true)}
                      >
                        显示全部 {orderedVersions.length} 个版本
                      </button>
                    )}
                    {picked && targetVersion && !versionMatches(picked, targetVersion) && (
                      <div className="muted-line" style={{ marginTop: 10, color: 'var(--danger)' }}>
                        这个文件不匹配当前实例，安装后可能无法加载。
                      </div>
                    )}
                    </>
                  ) : (
                    <>
                      <div className="muted-line">
                        {mcmodDownloadPage
                          ? '没有可直接安装的文件，可以打开 MC百科下载页下载后手动放进 mods。'
                          : '这个项目暂时没有可安装的文件。'}
                      </div>
                      {mcmodDownloadPage && (
                        <button
                          className="btn sm"
                          style={{ marginTop: 10 }}
                          onClick={() => window.open(mcmodDownloadPage, '_blank', 'noopener,noreferrer')}
                        >
                          <ExternalLink size={14} /> 打开 MC百科下载页
                        </button>
                      )}
                    </>
                  )}
                </>
              ) : null}
            </div>

            <div className="drawer-foot">
              <div className="field" style={{ padding: '0 0 12px', borderBottom: 'none' }}>
                <div className="field-info">
                  <div className="field-label">安装到</div>
                  <div className="field-desc">选一个已装好的版本实例</div>
                </div>
                <div className="field-control">
                  {versions.length ? (
                    <select
                      className="select"
                      style={{ width: 210 }}
                      value={targetInstance}
                      onChange={(e) => setTargetInstance(e.target.value)}
                    >
                      {versions.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.id}（{v.gameVersion}）
                        </option>
                      ))}
                    </select>
                  ) : (
                    <button className="btn sm" onClick={() => navigate('/versions')}>
                      去装游戏版本
                    </button>
                  )}
                </div>
              </div>
              <button
                className="btn primary lg"
                style={{ width: '100%' }}
                disabled={
                  installing ||
                  !detail ||
                  (!pickedExternal && (!detail.versions?.length || !targetInstance))
                }
                onClick={() => void install()}
              >
                {installing ? (
                  <Spinner size={16} />
                ) : pickedExternal ? (
                  <ExternalLink size={17} />
                ) : (
                  <DownloadIcon size={17} />
                )}
                {installing ? '正在创建任务…' : pickedExternal ? '打开 MC百科下载页' : '安装到实例'}
              </button>
            </div>
          </div>
        </div>
      )}

      <CurseForgeConnect
        open={cfOpen}
        onClose={() => setCfOpen(false)}
        onChanged={() => {
          setError(null);
          if (source === 'curseforge') setNonce((n) => n + 1);
        }}
      />

      <input
        ref={packInputRef}
        type="file"
        accept=".mrpack,.zip"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importPack(file);
        }}
      />
    </div>
  );
}
