import type { TaskEvent } from '@shared/types';

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function buildQuery(params?: Record<string, string | number | boolean | undefined | null>) {
  if (!params) return '';
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (!entries.length) return '';
  return '?' + entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
}

async function request<T>(
  method: string,
  path: string,
  options: { body?: unknown; params?: Record<string, string | number | boolean | undefined | null>; signal?: AbortSignal } = {}
): Promise<T> {
  const res = await fetch(`/api${path}${buildQuery(options.params)}`, {
    method,
    headers: options.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const obj = data as { error?: string; code?: string } | null;
    throw new ApiError(obj?.error || `请求失败 (${res.status})`, res.status, obj?.code);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, params?: Parameters<typeof request>[2] extends infer O ? (O extends { params?: infer P } ? P : never) : never) =>
    request<T>('GET', path, { params }),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, { body }),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, { body }),
  del: <T>(path: string) => request<T>('DELETE', path),
  upload: async <T>(
    path: string,
    file: File,
    params?: Record<string, string | number | boolean | undefined | null>
  ): Promise<T> => {
    const res = await fetch(`/api${path}${buildQuery(params)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      const obj = data as { error?: string; code?: string } | null;
      throw new ApiError(obj?.error || `上传失败 (${res.status})`, res.status, obj?.code);
    }
    return data as T;
  },
};

export function subscribeEvents(onEvent: (event: TaskEvent) => void): () => void {
  let source: EventSource | null = null;
  let closed = false;
  let retry = 0;

  const connect = () => {
    if (closed) return;
    source = new EventSource('/api/events');
    source.onmessage = (ev) => {
      try {
        onEvent(JSON.parse(ev.data) as TaskEvent);
      } catch {
        /* ignore malformed */
      }
    };
    source.onopen = () => {
      retry = 0;
    };
    source.onerror = () => {
      source?.close();
      if (closed) return;
      retry++;
      setTimeout(connect, Math.min(8000, 500 * retry));
    };
  };
  connect();

  return () => {
    closed = true;
    source?.close();
  };
}

export function formatBytes(bytes: number | undefined | null): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatNumber(n: number | undefined | null): string {
  if (!n) return '0';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)} 亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)} 万`;
  return n.toLocaleString('zh-CN');
}

export function timeAgo(iso?: string): string {
  if (!iso) return '';
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff) || diff < 0) return '';
  const min = Math.floor(diff / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

export function formatDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}
