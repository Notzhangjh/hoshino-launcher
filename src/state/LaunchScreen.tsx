import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  Check,
  CheckCircle2,
  Coffee,
  FileCode2,
  Loader2,
  Monitor,
  Package,
  Play,
  RotateCcw,
  UserRound,
  X,
  XCircle,
} from 'lucide-react';
import BrandMark from '../components/BrandMark';
import { api } from '../api';
import { loaderLabel } from '../format';
import { launcherApi } from '../services';
import { useApp } from './AppContext';
import { useTaskCenter } from './TaskCenter';
import type { LaunchStage, LaunchedGame, LoaderType, TaskInfo } from '@shared/types';

export interface LaunchTarget {
  id: string;
  gameVersion: string;
  loader: LoaderType;
  loaderVersion?: string;
}

type LaunchState = 'running' | 'done' | 'error';

interface LaunchSession {
  version: LaunchTarget;
  taskId: string;
  task: TaskInfo | null;
  state: LaunchState;
  error: string;
  startedAt: number;
}

interface LaunchScreenValue {
  start: (version: LaunchTarget) => Promise<void>;
}

const LaunchScreenContext = createContext<LaunchScreenValue | null>(null);

const STEPS: { key: LaunchStage; label: string; icon: typeof FileCode2 }[] = [
  { key: 'prepare', label: '版本', icon: FileCode2 },
  { key: 'auth', label: '账户', icon: UserRound },
  { key: 'java', label: 'Java', icon: Coffee },
  { key: 'files', label: '依赖', icon: Package },
  { key: 'process', label: '进程', icon: Play },
  { key: 'window', label: '窗口', icon: Monitor },
];

function stageIndex(stage: LaunchStage | undefined): number {
  const index = STEPS.findIndex((step) => step.key === stage);
  return index < 0 ? 0 : index;
}

function elapsedText(startedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const mins = Math.floor(seconds / 60);
  return `${String(mins).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function LaunchScreenProvider({ children }: { children: ReactNode }) {
  const { refreshVersions, account } = useApp();
  const { tasks, logsFor, toast } = useTaskCenter();
  const [session, setSession] = useState<LaunchSession | null>(null);
  const sessionRef = useRef<LaunchSession | null>(null);
  const [now, setNow] = useState(Date.now());
  const runningLaunch = tasks.some((item) => item.kind === 'launch' && item.state === 'running');

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const close = useCallback(() => {
    setSession(null);
  }, []);

  const start = useCallback(async (version: LaunchTarget) => {
    const current = sessionRef.current;
    if (current && current.state === 'running') return;
    if (runningLaunch) {
      toast('游戏正在启动中，进度在右下角任务托盘', 'info');
      return;
    }

    const startedAt = Date.now();
    setSession({
      version,
      taskId: '',
      task: null,
      state: 'running',
      error: '',
      startedAt,
    });
    try {
      const res = await launcherApi.launchTask(version.id);
      setSession((prev) => {
        if (!prev || prev.version.id !== version.id) return prev;
        const state: LaunchState =
          res.task.state === 'error' || res.task.state === 'cancelled'
            ? 'error'
            : res.task.state === 'done'
              ? 'done'
              : 'running';
        return {
          ...prev,
          taskId: res.taskId,
          task: res.task,
          state,
          error: res.task.error || '',
        };
      });
    } catch (e) {
      setSession((prev) =>
        prev
          ? {
              ...prev,
              state: 'error',
              error: e instanceof Error ? e.message : '无法创建启动任务',
            }
          : prev
      );
    }
  }, [runningLaunch, toast]);

  // TaskCenter already subscribes to SSE; mirror its task updates into the
  // launch session so every entrance uses the same live progress stream.
  useEffect(() => {
    if (!session?.taskId) return;
    const task = tasks.find((item) => item.id === session.taskId);
    if (!task) return;
    const state: LaunchState =
      task.state === 'error' || task.state === 'cancelled' ? 'error' : task.state === 'done' ? 'done' : 'running';
    setSession((prev) => {
      if (!prev || prev.taskId !== task.id) return prev;
      if (prev.task === task && prev.state === state) return prev;
      return { ...prev, task, state, error: task.error || (task.state === 'cancelled' ? '启动已取消' : '') };
    });
  }, [tasks, session?.taskId]);

  // A light poll makes the screen resilient if the SSE tab reconnects mid-launch.
  useEffect(() => {
    if (!session?.taskId || session.state !== 'running') return;
    let alive = true;
    const taskId = session.taskId;
    const poll = window.setInterval(async () => {
      try {
        const task = await api.get<TaskInfo>(`/tasks/${taskId}`);
        if (!alive) return;
        setSession((prev) => {
          if (!prev || prev.taskId !== task.id) return prev;
          const state: LaunchState =
            task.state === 'error' || task.state === 'cancelled' ? 'error' : task.state === 'done' ? 'done' : 'running';
          return { ...prev, task, state, error: task.error || (task.state === 'cancelled' ? '启动已取消' : '') };
        });
      } catch {
        /* SSE remains the primary channel */
      }
    }, 1600);
    return () => {
      alive = false;
      window.clearInterval(poll);
    };
  }, [session?.taskId, session?.state]);

  useEffect(() => {
    if (!session) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [session?.taskId, session?.state]);

  useEffect(() => {
    if (!session) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onKey);
    };
  }, [session, close]);

  useEffect(() => {
    if (!session || session.state !== 'done') return;
    void refreshVersions();
    const hold = Math.max(1300, 2600 - (Date.now() - session.startedAt));
    const timer = window.setTimeout(close, hold);
    return () => window.clearTimeout(timer);
  }, [session?.state, session?.startedAt, close, refreshVersions]);

  const value = useMemo(() => ({ start }), [start]);
  const task = session?.task ?? null;
  const progress = task?.progress;
  const percent = Math.max(0, Math.min(100, progress?.total ? (progress.current / progress.total) * 100 : 0));
  const stage = (progress?.stage ?? 'prepare') as LaunchStage;
  const currentStep = stage === 'done' ? STEPS.length : stageIndex(stage);
  const logs = session?.taskId ? logsFor(session.taskId) : [];
  const lastLog = logs.length ? logs[logs.length - 1] : '';
  const detail = progress?.detail || '';
  const done = session?.state === 'done';
  const failed = session?.state === 'error';
  const result = task?.result as LaunchedGame | undefined;

  return (
    <LaunchScreenContext.Provider value={value}>
      {children}
      {session ? (
        <div
          className={`launch-screen${done ? ' is-done' : ''}${failed ? ' is-error' : ''}`}
          style={{ '--launch-progress': `${percent}%` } as CSSProperties}
          role="dialog"
          aria-modal="true"
          aria-label={`正在启动 ${session.version.id}`}
        >
          <div className="launch-stars" aria-hidden="true" />
          <div className="launch-grid" aria-hidden="true" />

          <header className="launch-topbar">
            <div className="launch-brand">
              <BrandMark size={28} />
              <span>HOSHINO LAUNCHER</span>
            </div>
            <button className="launch-close" onClick={close} type="button">
              <X size={15} />
              {session.state === 'running' ? '收起' : '关闭'}
            </button>
          </header>

          <main className="launch-main">
            <div className="launch-orbit" aria-hidden="true">
              <span className="launch-ring launch-ring-a" />
              <span className="launch-ring launch-ring-b" />
              <span className="launch-ring launch-ring-c" />
              <span className="launch-ring-progress" />
              <span className="launch-orbit-dot dot-a" />
              <span className="launch-orbit-dot dot-b" />
              <span className="launch-orbit-dot dot-c" />
              <div className="launch-cube">
                <span className="cube-face face-top" />
                <span className="cube-face face-front" />
                <span className="cube-face face-side" />
                <span className="cube-face face-back" />
                <span className="cube-face face-bottom" />
                <span className="cube-face face-other" />
              </div>
              <span className="launch-core-glow" />
              <span className="launch-percent">
                {Math.round(percent)}
                <small>%</small>
              </span>
            </div>

            <div className="launch-copy">
              <div className="launch-eyebrow">
                LAUNCH SEQUENCE <span>·</span> {session.version.loader.toUpperCase()}
              </div>
              <h1>
                {failed ? '启动遇到问题' : done ? '欢迎回来' : '正在启动'}{' '}
                <em>{done ? account?.name || '冒险家' : session.version.id}</em>
              </h1>
              <div className="launch-vmeta">
                Minecraft {session.version.gameVersion} · {loaderLabel(session.version.loader)}
                {session.version.loaderVersion ? ` ${session.version.loaderVersion}` : ''}
              </div>
            </div>

            <div className={`launch-progress${progress?.total ? '' : ' is-indeterminate'}`} aria-hidden="true">
              <span className="launch-progress-fill" />
            </div>

            <div className="launch-status" aria-live="polite">
              <span className={`launch-status-icon${failed ? ' error' : done ? ' done' : ''}`}>
                {failed ? <XCircle size={16} /> : done ? <CheckCircle2 size={16} /> : <Loader2 size={16} className="spin" />}
              </span>
              <span className="launch-status-text">
                {failed ? '启动没有完成' : done ? '游戏已启动，祝你玩得开心' : progress?.label || '正在准备启动…'}
              </span>
              <span className="launch-elapsed">{elapsedText(session.startedAt, now)}</span>
            </div>

            <ol className="launch-steps" aria-label="启动阶段">
              {STEPS.map((step, index) => {
                const stepDone = done || index < currentStep;
                const stepActive = !failed && !done && index === currentStep;
                const Icon = step.icon;
                return (
                  <li className={`launch-step${stepDone ? ' is-complete' : ''}${stepActive ? ' is-active' : ''}`} key={step.key}>
                    <span className="launch-step-dot">
                      {stepDone ? <Check size={11} strokeWidth={3} /> : stepActive ? <span className="launch-step-pulse" /> : index + 1}
                    </span>
                    <Icon size={13} />
                    <span>{step.label}</span>
                  </li>
                );
              })}
            </ol>

            {failed ? (
              <div className="launch-error-panel">
                <div className="launch-error-title">失败原因</div>
                <div className="launch-error-text">{session.error || '请检查版本文件和 Java 设置后再试。'}</div>
                <div className="launch-error-actions">
                  <button className="launch-action primary" onClick={() => void start(session.version)} type="button">
                    <RotateCcw size={15} /> 重试
                  </button>
                  <button className="launch-action" onClick={close} type="button">
                    关闭
                  </button>
                </div>
              </div>
            ) : (
              <div className="launch-log" title={lastLog || detail}>
                <span className="launch-log-prompt">›</span>
                <span>{lastLog || detail || (done ? `进程 ${result?.pid ?? '已创建'} · 日志已写入` : '等待启动阶段…')}</span>
              </div>
            )}
          </main>

          <footer className="launch-footer">
            <span>MOONLIGHT IN THE BLOCKS</span>
            <span>{done && result?.pid ? `PID ${result.pid}` : 'ESC 收起 · 启动会在后台继续'}</span>
          </footer>
        </div>
      ) : null}
    </LaunchScreenContext.Provider>
  );
}

export function useLaunchScreen() {
  const ctx = useContext(LaunchScreenContext);
  if (!ctx) throw new Error('useLaunchScreen must be used inside LaunchScreenProvider');
  return ctx;
}
