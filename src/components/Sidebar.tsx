import { useState } from 'react';
import { Boxes, Check, ChevronUp, Download, Home, Plus, Settings, User } from 'lucide-react';
import { useApp } from '../state/AppContext';
import { useRoute, navigate } from '../router';
import BrandMark from './BrandMark';

const NAV = [
  { path: '/', label: '首页', icon: Home, exact: true },
  { path: '/versions', label: '游戏版本', icon: Boxes },
  { path: '/downloads', label: '下载中心', icon: Download },
  { path: '/settings', label: '设置', icon: Settings },
];

export default function Sidebar() {
  const route = useRoute();
  const { settings, versions, account, accounts, activeAccountId, switchAccount, system } = useApp();
  const [menuOpen, setMenuOpen] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);

  const choose = async (id: string) => {
    if (id === activeAccountId) {
      setMenuOpen(false);
      return;
    }
    setSwitching(id);
    try {
      await switchAccount(id);
      setMenuOpen(false);
    } finally {
      setSwitching(null);
    }
  };

  const active = (item: (typeof NAV)[number]) =>
    item.exact ? route.path === '/' : route.path === item.path || route.path.startsWith(`${item.path}/`);

  return (
    <aside className="sidebar">
      <div className="sidebar-logo">
        <BrandMark size={38} />
        <div>
          <div className="sidebar-name">Hoshino</div>
          <div className="sidebar-sub">星野色 · 月光启动器</div>
        </div>
      </div>

      <nav className="nav">
        {NAV.map((item) => (
          <button
            key={item.path}
            className={`nav-item ${active(item) ? 'active' : ''}`}
            onClick={() => navigate(item.path)}
          >
            <item.icon size={18} strokeWidth={2.1} />
            <span className="grow">{item.label}</span>
            {item.path === '/versions' && versions.length > 0 && <span className="nav-badge">{versions.length}</span>}
          </button>
        ))}
      </nav>

      <div className="sidebar-spacer" />

      <div className="sidebar-account">
        {menuOpen && (
          <div className="account-menu">
            <div className="account-menu-head">
              <span>切换账户</span>
              <button
                className="account-menu-manage"
                onClick={() => {
                  setMenuOpen(false);
                  navigate('/settings');
                }}
              >
                管理账户
              </button>
            </div>
            {accounts.length === 0 && (
              <div className="account-menu-empty">还没有绑定账户，去设置里登录或创建离线账户。</div>
            )}
            {accounts.map((item) => (
              <button
                key={item.id}
                className={`account-menu-row ${item.id === activeAccountId ? 'active' : ''}`}
                disabled={switching !== null}
                onClick={() => void choose(item.id)}
              >
                <span className="account-menu-avatar">
                  {item.avatarUrl ? <img src={item.avatarUrl} alt="" /> : <User size={15} />}
                </span>
                <span className="account-menu-name">
                  {item.name}
                  <small>{item.type === 'microsoft' ? '微软正版' : '离线'}</small>
                </span>
                {switching === item.id ? (
                  <span className="account-menu-check">…</span>
                ) : item.id === activeAccountId ? (
                  <Check size={15} className="account-menu-check" />
                ) : null}
              </button>
            ))}
            <button
              className="account-menu-add"
              onClick={() => {
                setMenuOpen(false);
                navigate('/settings');
              }}
            >
              <Plus size={15} /> 添加账户
            </button>
          </div>
        )}
        <button
          className={`sidebar-player ${menuOpen ? 'open' : ''}`}
          onClick={() => setMenuOpen((open) => !open)}
          title="切换账户"
        >
          <div className="player-avatar">
            {account?.avatarUrl ? <img src={account.avatarUrl} alt="" /> : <User size={17} />}
          </div>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="player-name">{account?.name || settings?.playerName || 'Steve'}</div>
            <div className="player-sub">
              {account ? (account.type === 'microsoft' ? '微软正版' : '离线账户') : '离线账户'}
            </div>
          </div>
          <ChevronUp size={14} className={`account-chevron ${menuOpen ? 'open' : ''}`} />
        </button>
      </div>

      <div className="sidebar-foot">
        <span>v{system?.appVersion || '0.2.8'}</span>
        <span>·</span>
        <span>非官方启动器</span>
      </div>
    </aside>
  );
}
