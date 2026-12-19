export class ApiError extends Error {
  status: number;
  details: any;
  constructor(status: number, message: string, details?: any) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** Fired whenever a staff (/api/admin) request is rejected as unauthenticated. */
export const SESSION_EXPIRED_EVENT = 'es:session-expired';

const BASE = (import.meta as any).env?.VITE_API_BASE ?? '';
export async function downloadFile(path: string, fallbackFilename: string): Promise<void> {
  const isXlsx = fallbackFilename.toLowerCase().endsWith('.xlsx');
  const expectedType = isXlsx
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : 'text/csv';
  const headers: Record<string, string> = {};
  const token = path.startsWith('/api/admin') ? staffToken.get() : null;
  if (token) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method: 'GET',
      credentials: 'include',
      headers: Object.keys(headers).length ? headers : undefined,
    });
  } catch {
    throw new ApiError(0, 'Could not reach the API to download the export. Please try again.');
  }

  if (!response.ok) {
    const text = await response.text();
    let message = `Export download failed (${response.status}).`;
    try {
      const error = JSON.parse(text);
      if (typeof error?.error === 'string') message = error.error;
    } catch {
      if (response.status === 404) message = 'Export endpoint was not found. Refresh the site and try again.';
    }
    if (response.status === 401 && path.startsWith('/api/admin')) {
      staffToken.set(null);
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    }
    throw new ApiError(response.status, message);
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes(expectedType)) {
    const body = await response.text();
    throw new ApiError(502, `The export endpoint returned ${contentType || 'an unknown format'}, not ${isXlsx ? 'an Excel workbook' : 'CSV'}. ${body.slice(0, 160)}`);
  }

  const disposition = response.headers.get('content-disposition') ?? '';
  const serverFilename = /filename="?([^";]+)"?/i.exec(disposition)?.[1];
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = serverFilename || fallbackFilename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export const assetUrl = (path: string | null | undefined) => {
  if (!path) return undefined;
  if (/^https?:\/\//.test(path)) return path;
  return `${BASE}${path}`;
};
const TOKEN_KEY = 'es-staff-token';
let memoryToken: string | null = null;

export const staffToken = {
  get: (): string | null => {
    if (memoryToken) return memoryToken;
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set: (t: string | null) => {
    memoryToken = t;
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      // The in-memory copy still carries this visit when storage is blocked.
    }
  },
};

async function request<T>(method: string, path: string, body?: unknown, isForm?: boolean, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (body && !isForm) headers['Content-Type'] = 'application/json';
  const token = path.startsWith('/api/admin') ? staffToken.get() : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timeout = window.setTimeout(abort, 20_000);
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      credentials: 'include',
      headers: Object.keys(headers).length ? headers : undefined,
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
      signal: controller.signal,
    });
    text = await res.text();
  } catch (error) {
    if (!signal?.aborted && controller.signal.aborted) {
      throw new ApiError(408, 'The server took too long to respond. Please try again.');
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    if (res.status === 401 && path.startsWith('/api/admin') && path !== '/api/admin/login') {
      staffToken.set(null);
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    }
    const message = typeof data === 'object' && data?.error ? data.error : `Request failed (${res.status})`;
    throw new ApiError(res.status, message, typeof data === 'object' ? data?.details : undefined);
  }
  return data as T;
}

export const api = {
  get: <T = any>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, undefined, signal),
  post: <T = any>(path: string, body?: unknown) => request<T>('POST', path, body),
  patch: <T = any>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  put: <T = any>(path: string, body?: unknown) => request<T>('PUT', path, body),
  del: <T = any>(path: string) => request<T>('DELETE', path),
  upload: <T = any>(path: string, form: FormData) => request<T>('POST', path, form, true),
};
