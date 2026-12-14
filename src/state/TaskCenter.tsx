import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, Loader2, X, XCircle } from 'lucide-react';
import { api, subscribeEvents } from '../api';
import type { TaskInfo } from '@shared/types';

type ToastType = 'info' | 'success' | 'error';
interface Toast {
  id: number;
  type: ToastType;
  text: string;
}

interface TaskCenterValue {
  tasks: TaskInfo[];
  running: TaskInfo[];
  cancel: (id: string) => Promise<void>;
  toast: (text: string, type?: ToastType) => void;
  logsFor: (id: string) => string[];
}

const TaskCenterContext = createContext<TaskCenterValue | null>(null);
let toastSeq = 1;

export function TaskCenterProvider({ children }: { children: ReactNode }) {
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const logsRef = useRef<Record<string, string[]>>({});
  const [, forceRender] = useState(0);

  const toast = useCallback((text: string, type: ToastType = 'info') => {
    const id = toastSeq++;
    setToasts((prev) => [...prev.slice(-4), { id, type, text }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), type === 'error' ? 6500 : 3800);
  }, []);

  const upsertTask = useCallback(
    (task: TaskInfo, notify = true) => {
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === task.id);
        if (idx === -1) return [...prev, task];
        const next = prev.slice();
        next[idx] = task;
        return next;
      });
      if (notify && task.state === 'error') toast(task.error || `${task.title} 失败`, 'error');
      if (notify && task.state === 'done' && (task.kind === 'install' || task.kind === 'launch' || task.kind === 'repair')) {
        toast(`${task.title} 完成`, 'success');
      }
      if (task.state !== 'running' && notify) {
        setTimeout(
          () =>
            setTasks((prev) => {
              const t = prev.find((x) => x.id === task.id);
              if (!t || t.state === 'running') return prev;
              return prev.filter((x) => x.id !== task.id);
            }),
          task.state === 'error' ? 9000 : 4500
        );
      }
    },
    [toast]
  );

  useEffect(() => {
    api.get<TaskInfo[]>('/tasks')
      .then((list) => list.filter((task) => task.state === 'running').forEach((task) => upsertTask(task, false)))
      .catch(() => {});
    const off = subscribeEvents((event) => {
      if (event.type === 'task' && event.task) upsertTask(event.task);
      if (event.type === 'log' && event.taskId && event.line) {
        const arr = logsRef.current[event.taskId] || (logsRef.current[event.taskId] = []);
        arr.push(event.line);
        if (arr.length > 400) arr.shift();
        forceRender((v) => v + 1);
      }
    });
    return off;
  }, [upsertTask]);

  const cancel = useCallback(async (id: string) => {
    await api.post(`/tasks/${id}/cancel`);
  }, []);

  const logsFor = useCallback((id: string) => logsRef.current[id] || [], []);

  const running = useMemo(() => tasks.filter((t) => t.state === 'running'), [tasks]);
  const value = useMemo(
    () => ({ tasks, running, cancel, toast, logsFor }),
    [tasks, running, cancel, toast, logsFor]
  );

  return (
    <TaskCenterContext.Provider value={value}>
      {children}
      <div className="task-tray">
        {running.slice(0, 3).map((task) => {
          const p = task.progress;
          const percent = p.total > 0 ? Math.min(100, (p.current / p.total) * 100) : 0;
          return (
            <div className="task-card" key={task.id}>
              <div className="task-head">
                <Loader2 size={15} className="spin" style={{ animation: 'spin 0.9s linear infinite', color: 'var(--accent)' }} />
                <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {task.title}
                </span>
                <button className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => cancel(task.id)} title="取消">
                  <X size={14} />
                </button>
              </div>
              <div className={`progress ${p.total > 0 ? '' : 'indeterminate'}`} style={{ marginTop: 9 }}>
                <div className="progress-bar" style={{ width: `${percent}%` }} />
              </div>
              <div className="task-detail">
                <span className="label">{p.label || '准备中…'}</span>
                <span className="speed">
                  {p.total > 0 ? `${Math.round(percent)}%` : ''}
                  {p.speed ? ` · ${(p.speed / 1024 / 1024).toFixed(1)} MB/s` : ''}
                </span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="toast-host">
        {toasts.map((t) => (
          <div className={`toast ${t.type}`} key={t.id}>
            <span className="toast-icon">
              {t.type === 'error' ? <XCircle size={16} /> : t.type === 'success' ? <CheckCircle2 size={16} /> : <Loader2 size={16} />}
            </span>
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </TaskCenterContext.Provider>
  );
}

export function useTaskCenter() {
  const ctx = useContext(TaskCenterContext);
  if (!ctx) throw new Error('useTaskCenter must be used inside TaskCenterProvider');
  return ctx;
}
