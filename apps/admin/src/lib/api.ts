// The admin's one way to call the API. Same origin (the dev proxy / the production reverse proxy), session cookie.
export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const BASE = import.meta.env.VITE_API_URL ?? '';

export async function api<T = any>(path: string, init: { method?: string; body?: unknown; query?: Record<string, unknown> } = {}): Promise<T> {
  const qs = init.query ? `?${new URLSearchParams(Object.entries(init.query).filter(([, v]) => v !== undefined && v !== '' && v !== null)
    .map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : String(v)]))}` : '';
  const res = await fetch(`${BASE}${path}${qs}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    credentials: 'include',
    headers: init.body !== undefined && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    body: init.body instanceof FormData ? init.body : init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const issues = (data.details?.issues as { path: string; message: string }[] | undefined)?.map((i) => `${i.path}: ${i.message}`).join('; ');
    throw new ApiError(res.status, data.error ?? 'error', issues ? `${data.message}: ${issues}` : data.message ?? `HTTP ${res.status}`, data.details);
  }
  return data as T;
}

export const post = <T = any>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body });
export const del = <T = any>(path: string, query?: Record<string, unknown>) => api<T>(path, { method: 'DELETE', query });

export async function upload(files: FileList | File[], folder = 'general'): Promise<{ id: string; url: string }[]> {
  const fd = new FormData();
  for (const f of Array.from(files)) fd.append('file', f);
  return (await api<{ files: { id: string; url: string }[] }>(`/admin/media?folder=${folder}`, { method: 'POST', body: fd })).files;
}

// A file from the API (a CSV export): saved under the name the server gives it.
export async function download(path: string, fallbackName: string) {
  const res = await fetch(`${BASE}${path}`, { credentials: 'include' });
  if (!res.ok) throw new ApiError(res.status, 'error', `Download failed (HTTP ${res.status})`);
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
