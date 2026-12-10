import { Boxes, Download, Home, Settings, User } from 'lucide-react';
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
  const { settings, versions, account, system } = useApp();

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

      <button className="sidebar-player" onClick={() => navigate('/settings')} title="账户设置">
        <div className="player-avatar">
          <User size={17} />
        </div>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="player-name">{settings?.playerName || 'Steve'}</div>
          <div className="player-sub">{account?.type === 'microsoft' ? '微软正版' : '离线账户'}</div>
        </div>
      </button>

      <div className="sidebar-foot">
        <span>v{system?.appVersion || '0.2.6'}</span>
        <span>·</span>
        <span>非官方启动器</span>
      </div>
    </aside>
  );
}
