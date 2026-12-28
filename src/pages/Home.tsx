import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Boxes, ChevronRight, Image as ImageIcon, Layers, Package, Play, Sparkles, Trash2 } from 'lucide-react';
import { useApp } from '../state/AppContext';
import { useLaunchScreen } from '../state/LaunchScreen';
import { useTaskCenter } from '../state/TaskCenter';
import { useSelectedVersion } from '../state/useSelectedVersion';
import { navigate } from '../router';
import { api } from '../api';
import { EmptyState, Modal } from '../components/ui';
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
  const { settings, versions, loadingVersions, system, saveSettings } = useApp();
  const { start } = useLaunchScreen();
  const { selected, select } = useSelectedVersion(versions);
  const { toast } = useTaskCenter();

  const [bgOpen, setBgOpen] = useState(false);
  const [bgFile, setBgFile] = useState<File | null>(null);
  const [bgObjectUrl, setBgObjectUrl] = useState('');
  const [bgOpacity, setBgOpacity] = useState(0.45);
  const [bgBusy, setBgBusy] = useState(false);
  const [bgError, setBgError] = useState('');
  const bgInputRef = useRef<HTMLInputElement>(null);

  const bgName = settings?.homeBackground || '';
  const bgSavedOpacity = settings?.homeBackgroundOpacity ?? 0.45;
  const bgUrl = bgName ? `/api/home/background?v=${encodeURIComponent(bgName)}` : '';
  const bgPreviewUrl = bgObjectUrl || bgUrl;

  const current = versions.find((v) => v.id === selected);
  const player = settings?.playerName || 'Steve';

  async function launch(version?: LocalVersion) {
    const target = version || current;
    if (!target) return;
    await start(target);
  }

  useEffect(() => {
    if (!bgFile) {
      setBgObjectUrl('');
      return;
    }
    const url = URL.createObjectURL(bgFile);
    setBgObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [bgFile]);

  function openBackgroundDialog() {
    setBgFile(null);
    setBgError('');
    setBgOpacity(bgSavedOpacity);
    setBgOpen(true);
  }

  function pickBackground(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      setBgError('只支持 JPG、PNG、WebP 或 GIF 图片');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setBgError('图片不能超过 10 MB，请换一张小一点的图片');
      return;
    }
    setBgError('');
    setBgFile(file);
  }

  async function saveBackground() {
    if (!settings) return;
    if (!bgFile && !bgName) {
      setBgError('请先选择一张图片');
      return;
    }
    setBgBusy(true);
    setBgError('');
    try {
      let nextName = bgName;
      if (bgFile) {
        const uploaded = await api.upload<{ fileName: string }>('/home/background', bgFile);
        nextName = uploaded.fileName;
      }
      await saveSettings({ homeBackground: nextName, homeBackgroundOpacity: bgOpacity });
      setBgOpen(false);
      setBgFile(null);
      toast('首页背景已保存', 'success');
    } catch (err) {
      setBgError(err instanceof Error ? err.message : '背景保存失败，请再试一次');
    } finally {
      setBgBusy(false);
    }
  }

  async function removeBackground() {
    setBgBusy(true);
    setBgError('');
    try {
      await saveSettings({ homeBackground: '' });
      setBgOpen(false);
      setBgFile(null);
      toast('首页背景已移除', 'info');
    } catch (err) {
      setBgError(err instanceof Error ? err.message : '背景移除失败，请再试一次');
    } finally {
      setBgBusy(false);
    }
  }

  const recent = versions.slice(0, 4);

  return (
    <div className={`page home-page${bgName ? ' has-home-bg' : ''}`}>
      {bgName && (
        <div className="home-backdrop" aria-hidden="true">
          <img src={bgUrl} alt="" draggable={false} style={{ opacity: bgSavedOpacity }} />
        </div>
      )}
      <div className="page-body">
        <section className="hero">
          <button
            className="hero-bg-btn"
            onClick={openBackgroundDialog}
            disabled={!settings}
            title="设置这个启动页面的背景图片"
          >
            <ImageIcon size={14} />
            {bgName ? '更换背景' : '设置背景'}
          </button>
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
                <button className="hero-launch" onClick={() => launch()} disabled={!current}>
                  <Play size={18} fill="currentColor" />
                  启动游戏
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

      <Modal
        open={bgOpen}
        title="首页背景"
        sub="只作用于可以启动游戏的这一页，其他页面不会显示或修改这张图片。"
        width={560}
        onClose={() => {
          if (!bgBusy) setBgOpen(false);
        }}
        footer={
          <>
            {bgName && (
              <button className="btn ghost danger" onClick={() => void removeBackground()} disabled={bgBusy}>
                <Trash2 size={14} />
                移除背景
              </button>
            )}
            <span className="grow" />
            <button className="btn ghost" onClick={() => setBgOpen(false)} disabled={bgBusy}>
              取消
            </button>
            <button
              className="btn primary"
              onClick={() => void saveBackground()}
              disabled={bgBusy || (!bgFile && !bgName)}
            >
              {bgBusy ? '保存中…' : '保存背景'}
            </button>
          </>
        }
      >
        <div className="home-bg-editor">
          <div className="home-bg-preview">
            {bgPreviewUrl ? (
              <img src={bgPreviewUrl} alt="首页背景预览" style={{ opacity: bgOpacity }} />
            ) : (
              <div className="home-bg-preview-empty">
                <ImageIcon size={26} />
                <span>还没有选择图片</span>
              </div>
            )}
          </div>
          <input
            ref={bgInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            style={{ display: 'none' }}
            onChange={pickBackground}
          />
          <div className="home-bg-controls">
            <button
              className="btn"
              onClick={() => bgInputRef.current?.click()}
              disabled={bgBusy}
            >
              <ImageIcon size={15} />
              {bgFile ? '重新选择图片' : bgName ? '更换图片' : '选择图片'}
            </button>
            <span className="home-bg-filename">
              {bgFile ? bgFile.name : bgName ? '当前使用中的背景' : 'JPG / PNG / WebP / GIF，最大 10 MB'}
            </span>
          </div>
          <div className="home-bg-range-row">
            <span>不透明度</span>
            <input
              className="home-bg-range"
              type="range"
              min={5}
              max={95}
              step={1}
              value={Math.round(bgOpacity * 100)}
              onChange={(e) => setBgOpacity(Number(e.target.value) / 100)}
              disabled={bgBusy}
            />
            <span className="home-bg-percent">{Math.round(bgOpacity * 100)}%</span>
          </div>
          <div className="home-bg-hint">
            数值越低，背景图片越淡；文字、按钮和卡片会自动垫上一层半透明底色，保持清晰。
          </div>
          {bgError && <div className="home-bg-error">{bgError}</div>}
        </div>
      </Modal>
    </div>
  );
}
