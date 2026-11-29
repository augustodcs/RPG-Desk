const TOKEN_STORAGE_KEY = 'rpgdesk_auth_token';

export function getStoredAuthToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredAuthToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage block
  }
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { json?: unknown } = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  const token = getStoredAuthToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.json !== undefined) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...options,
    credentials: 'include',
    headers,
    body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
  });

  const isJson = res.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? ((await res.json()) as Record<string, unknown>) : null;

  if (!res.ok) {
    const errMsg =
      (payload && typeof payload.error === 'string' ? payload.error : null) ??
      `Erro HTTP ${res.status}`;
    throw new ApiError(errMsg, res.status);
  }

  return payload as T;
}

export async function uploadMediaFile(
  file: File,
  campaignId = 'global',
  preset: 'avatar' | 'item' | 'cover' | 'map' = 'item',
  rotateDeg: 0 | 90 | 180 | 270 = 0
): Promise<string> {
  const form = new FormData();
  form.append('file', file);

  const headers = new Headers();
  const token = getStoredAuthToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const res = await fetch(
    `/api/media/upload?campaignId=${encodeURIComponent(campaignId)}&preset=${preset}&rotate=${rotateDeg}`,
    {
      method: 'POST',
      credentials: 'include',
      headers,
      body: form,
    }
  );
  const data = (await res.json()) as { url?: string; error?: string };
  if (!res.ok || !data.url) {
    throw new Error(data.error ?? 'Falha ao enviar imagem.');
  }
  return data.url;
}
