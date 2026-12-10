import { useEffect, useRef } from 'react';
import { AppProvider, useApp } from './state/AppContext';
import { TaskCenterProvider, useTaskCenter } from './state/TaskCenter';
import { LaunchScreenProvider } from './state/LaunchScreen';
import { api, subscribeEvents } from './api';
import type { UpdateInfo } from '@shared/types';
import { useRoute } from './router';
import Sidebar from './components/Sidebar';
import TitleBar from './components/TitleBar';
import Home from './pages/Home';
import Versions from './pages/Versions';
import Downloads from './pages/Downloads';
import Instance from './pages/Instance';
import Settings from './pages/Settings';

function Shell() {
  const route = useRoute();
  const { refreshVersions, settings } = useApp();
  const { toast } = useTaskCenter();
  const autoChecked = useRef(false);

  useEffect(() => {
    const off = subscribeEvents((event) => {
      if (event.type === 'task' && event.task && event.task.state !== 'running') {
        if (event.task.kind === 'install' || event.task.kind === 'uninstall' || event.task.kind === 'delete') {
          void refreshVersions();
        }
      }
    });
    return off;
  }, [refreshVersions]);

  useEffect(() => {
    if (!settings || autoChecked.current) return;
    if (settings.autoCheckUpdate === false || !settings.updateFeed?.trim()) return;
    autoChecked.current = true;
    api
      .get<UpdateInfo>('/update/check', { feed: settings.updateFeed })
      .then((info) => {
        if (info.hasUpdate) {
          toast(`发现新版本 ${info.latestVersion}，在「设置」里可以更新`, 'info');
        }
      })
      .catch(() => {
        /* 启动时检查失败不打扰用户 */
      });
  }, [settings, toast]);

  const seg = route.segments[0] || '';
  let page: React.ReactNode;
  switch (seg) {
    case 'versions':
      page = <Versions />;
      break;
    case 'downloads':
      page = <Downloads tab={route.query.get('tab')} />;
      break;
    case 'instance':
      page = <Instance id={route.segments[1]} />;
      break;
    case 'settings':
      page = <Settings />;
      break;
    default:
      page = <Home />;
  }

  return (
    <div className="app-shell">
      <div className="layout">
        <Sidebar />
        <div className="content">
          <TitleBar />
          {page}
        </div>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <TaskCenterProvider>
        <LaunchScreenProvider>
          <Shell />
        </LaunchScreenProvider>
      </TaskCenterProvider>
    </AppProvider>
  );
}
