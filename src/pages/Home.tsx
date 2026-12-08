import { useState } from 'react';
import { Boxes, ChevronRight, Layers, Package, Play, Sparkles } from 'lucide-react';
import { useApp } from '../state/AppContext';
import { useTaskCenter } from '../state/TaskCenter';
import { useSelectedVersion } from '../state/useSelectedVersion';
import { launcherApi } from '../services';
import { navigate } from '../router';
import { EmptyState } from '../components/ui';
import { loaderClass, loaderLabel, loaderShort } from '../format';
import type { LocalVersion } from '@shared/types';

const QUICK = [
  { label: '下载游戏版本', desc: '官方源 · 镜像加速', icon: Boxes, path: '/downloads?tab=version' },
  { label: '找模组', desc: 'CF · Modrinth · 百科', icon: Package, path: '/downloads?tab=mod' },
  { label: '光影包', desc: '让阳光穿过树叶', icon: Sparkles, path: '/downloads?tab=shader' },
  { label: '材质包', desc: '给世界换一种颜色', icon: Layers, path: '/downloads?tab=resourcepack' },
];

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return '夜深了';
  if (h < 11) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

export default function Home() {
  const { settings, versions, loadingVersions, system } = useApp();
  const { toast } = useTaskCenter();
  const { selected, select } = useSelectedVersion(versions);
  const [launching, setLaunching] = useState(false);

  const current = versions.find((v) => v.id === selected);
  const player = settings?.playerName || 'Steve';

  async function launch(version?: LocalVersion) {
    const target = version || current;
    if (!target) return;
    setLaunching(true);
    try {
      await launcherApi.launchVersion(target.id, player);
      toast(`已启动 ${target.id}`, 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动失败', 'error');
    } finally {
      setLaunching(false);
    }
  }

  const recent = versions.slice(0, 4);

  return (
    <div className="page">
      <div className="page-body">
        <section className="hero">
          <div className="hero-spacer" />
          <div className="hero-copy">
            <div className="hero-label">HOSHINO LAUNCHER · {greeting()}</div>
            <div className="hero-version">{player}，{greeting()}</div>
            <div className="hero-sub">
              {current
                ? `当前版本 ${current.id} · ${current.gameVersion} · ${loaderLabel(current.loader)}`
                : '月光已经落进方块里了，先装一个版本吧'}
            </div>
          </div>
          <div className="hero-actions">
            {versions.length > 0 ? (
              <>
                <select className="hero-select" value={selected} onChange={(e) => select(e.target.value)}>
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.id}（{v.gameVersion}）
                    </option>
                  ))}
                </select>
                <button className="hero-launch" onClick={() => launch()} disabled={!current || launching}>
                  {launching ? <span className="spinner" /> : <Play size={18} fill="currentColor" />}
                  {launching ? '正在点亮…' : '启动游戏'}
                </button>
              </>
            ) : (
              <button className="hero-launch" onClick={() => navigate('/versions')}>
                <Boxes size={18} />
                去装第一个版本
              </button>
            )}
          </div>
        </section>

        <div className="home-grid" style={{ marginTop: 14 }}>
          <div className="card" style={{ minWidth: 0 }}>
            <div className="row" style={{ padding: '16px 18px 10px', justifyContent: 'space-between' }}>
              <div className="card-title">
                <Boxes size={16} /> 我的版本
              </div>
              <button className="btn ghost sm" onClick={() => navigate('/versions')}>
                管理 <ChevronRight size={14} />
              </button>
            </div>
            {loadingVersions ? (
              <div style={{ padding: '10px 18px 18px' }}>
                {[0, 1, 2].map((i) => (
                  <div className="skeleton" key={i} style={{ height: 62, marginBottom: 8 }} />
                ))}
              </div>
            ) : recent.length === 0 ? (
              <EmptyState
                icon={<Boxes size={30} />}
                title="没有找到已安装的版本"
                desc="去下载中心挑一个正式版，或者用 Fabric 装个整合包"
              >
                <button className="btn primary" onClick={() => navigate('/versions')}>
                  下载游戏版本
                </button>
              </EmptyState>
            ) : (
              <div className="version-list" style={{ padding: '0 12px 14px' }}>
                {recent.map((v) => (
                  <div
                    key={v.id}
                    className={`version-row ${v.id === selected ? 'selected' : ''}`}
                    onClick={() => select(v.id)}
                    onDoubleClick={() => launch(v)}
                  >
                    <div className={`version-icon ${loaderClass(v.loader)}`}>{loaderShort(v.loader)}</div>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="version-name">{v.id}</div>
                      <div className="version-meta">
                        {v.gameVersion} · {loaderLabel(v.loader)}
                        {v.loaderVersion ? ` ${v.loaderVersion}` : ''}
                      </div>
                    </div>
                    <button
                      className="icon-btn active"
                      title="启动"
                      onClick={(e) => {
                        e.stopPropagation();
                        void launch(v);
                      }}
                    >
                      <Play size={16} fill="currentColor" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="home-side">
            <div className="card card-pad">
              <div className="card-title">
                <Sparkles size={16} /> 快速下载
              </div>
              <div className="quick-links" style={{ marginTop: 12 }}>
                {QUICK.map((q) => (
                  <button className="quick-link" key={q.path} onClick={() => navigate(q.path)}>
                    <span className="quick-icon">
                      <q.icon size={17} />
                    </span>
                    <span className="grow" style={{ minWidth: 0, textAlign: 'left' }}>
                      <span className="quick-title">{q.label}</span>
                      <span className="quick-desc">{q.desc}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="card card-pad" style={{ marginTop: 14 }}>
              <div className="card-title">运行环境</div>
              <div className="stat-grid" style={{ marginTop: 12 }}>
                <div className="stat">
                  <div className="stat-value">{versions.length}</div>
                  <div className="stat-label">已装版本</div>
                </div>
                <div className="stat">
                  <div className="stat-value">{settings?.memoryMB ? `${(settings.memoryMB / 1024).toFixed(1)}G` : '—'}</div>
                  <div className="stat-label">内存分配</div>
                </div>
                <div className="stat">
                  <div className="stat-value">{settings?.downloadSource === 'official' ? '官方' : '镜像'}</div>
                  <div className="stat-label">下载源</div>
                </div>
              </div>
              <div style={{ marginTop: 12 }}>
                <div className="kv">
                  <span className="muted">游戏目录</span>
                  <span className="mono ellipsis" title={settings?.gameDir}>
                    {settings?.gameDir || '—'}
                  </span>
                </div>
                <div className="kv" style={{ borderBottom: 'none' }}>
                  <span className="muted">系统</span>
                  <span>
                    {system ? `${system.platform} ${system.arch}` : '—'} · {system?.java.length ?? 0} 个 Java
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
