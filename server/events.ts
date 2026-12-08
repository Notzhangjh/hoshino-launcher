import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { TaskEvent, TaskInfo, TaskProgress, TaskState } from '../shared/types.js';

const bus = new EventEmitter();
bus.setMaxListeners(64);

const tasks = new Map<string, Task>();
let lastEmit = 0;

function broadcast(event: TaskEvent) {
  bus.emit('event', event);
}

export function onEvent(listener: (e: TaskEvent) => void) {
  bus.on('event', listener);
  return () => bus.off('event', listener);
}

export class Task {
  readonly info: TaskInfo;
  readonly logs: string[] = [];
  cancelled = false;
  /** Called by route handlers that need to clean up child processes. */
  onCancel?: () => void;

  constructor(kind: string, title: string) {
    this.info = {
      id: randomUUID(),
      kind,
      title,
      state: 'running',
      progress: { current: 0, total: 0, label: '' },
      startedAt: new Date().toISOString(),
    };
    tasks.set(this.info.id, this);
    emitTask(this, true);
  }

  get id() {
    return this.info.id;
  }

  update(patch: Partial<TaskProgress> & { title?: string }) {
    if (this.info.state !== 'running') return;
    if (patch.title) this.info.title = patch.title;
    Object.assign(this.info.progress, patch);
    emitTask(this, false);
  }

  log(line: string) {
    const clean = line.replace(/\r$/, '');
    if (!clean) return;
    this.logs.push(clean);
    if (this.logs.length > 800) this.logs.shift();
    broadcast({ type: 'log', taskId: this.id, line: clean });
  }

  done(result?: unknown) {
    this.info.state = 'done';
    this.info.result = result;
    this.info.progress = { ...this.info.progress, current: this.info.progress.total };
    this.info.finishedAt = new Date().toISOString();
    emitTask(this, true);
    return result;
  }

  fail(error: unknown) {
    this.info.state = 'error';
    this.info.error = error instanceof Error ? error.message : String(error);
    this.info.finishedAt = new Date().toISOString();
    this.log(`错误：${this.info.error}`);
    emitTask(this, true);
  }

  cancel() {
    if (this.info.state !== 'running') return;
    this.cancelled = true;
    this.info.state = 'cancelled';
    this.info.finishedAt = new Date().toISOString();
    try {
      this.onCancel?.();
    } catch {
      /* ignore */
    }
    emitTask(this, true);
  }

  /** Throws if cancelled. Call inside long loops. */
  checkCancelled() {
    if (this.cancelled) throw new TaskCancelledError();
  }
}

export class TaskCancelledError extends Error {
  constructor() {
    super('任务已取消');
    this.name = 'TaskCancelledError';
  }
}

function emitTask(task: Task, force: boolean) {
  const now = Date.now();
  if (!force && now - lastEmit < 120) return;
  lastEmit = now;
  broadcast({ type: 'task', task: { ...task.info, progress: { ...task.info.progress } } });
}

export function createTask(kind: string, title: string) {
  return new Task(kind, title);
}

export function getTask(id: string) {
  return tasks.get(id) ?? null;
}

export function listTasks() {
  return [...tasks.values()].map((t) => ({ ...t.info, progress: { ...t.info.progress } }));
}

export function getTaskLogs(id: string) {
  return tasks.get(id)?.logs ?? [];
}

export function cancelTask(id: string) {
  const t = tasks.get(id);
  if (!t) return false;
  t.cancel();
  return true;
}

/** Drop finished tasks older than 30 minutes. */
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, t] of tasks) {
    if (t.info.state !== 'running' && t.info.finishedAt && Date.parse(t.info.finishedAt) < cutoff) {
      tasks.delete(id);
    }
  }
}, 5 * 60 * 1000).unref?.();

export function stateToLabel(state: TaskState) {
  switch (state) {
    case 'running':
      return '进行中';
    case 'done':
      return '已完成';
    case 'error':
      return '失败';
    case 'cancelled':
      return '已取消';
  }
}
