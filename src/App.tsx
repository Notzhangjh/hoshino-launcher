import { useCallback, useEffect, useRef, useState } from 'react';
import { AppProvider, useApp } from './state/AppContext';
import { TaskCenterProvider, useTaskCenter } from './state/TaskCenter';
import { api, subscribeEvents } from './api';
import type { UpdateInfo } from '@shared/types';
import { useRoute } from './router';
import Sidebar from './components/Sidebar';
import TitleBar from './components/TitleBar';
import LaunchIntro from './components/LaunchIntro';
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

const INTRO_SEEN_KEY = 'hoshino-intro-seen';

function IntroGate({ children }: { children: React.ReactNode }) {
  const { settings } = useApp();
  const [visible, setVisible] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const replay = () => {
      setTick((n) => n + 1);
      setVisible(true);
    };
    window.addEventListener('hoshino:replay-intro', replay);
    return () => window.removeEventListener('hoshino:replay-intro', replay);
  }, []);

  useEffect(() => {
    if (!settings) return;
    const forced = new URLSearchParams(window.location.search).has('intro');
    const seen = window.sessionStorage.getItem(INTRO_SEEN_KEY) === '1';
    if (forced || (settings.introEnabled !== false && !seen)) {
      setVisible(true);
    }
  }, [settings]);

  const finish = useCallback(() => {
    window.sessionStorage.setItem(INTRO_SEEN_KEY, '1');
    setVisible(false);
  }, []);

  return (
    <>
      {children}
      {visible && <LaunchIntro key={tick} onDone={finish} />}
    </>
  );
}

export default function App() {
  return (
    <AppProvider>
      <TaskCenterProvider>
        <IntroGate>
          <Shell />
        </IntroGate>
      </TaskCenterProvider>
    </AppProvider>
  );
}
