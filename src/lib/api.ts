// In-memory Bearer token store (never saved to localStorage/sessionStorage for security)
let memoryToken = '';

export function setAuthToken(token: string) {
  memoryToken = token;
}

export function getAuthToken(): string {
  return memoryToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (memoryToken) {
    headers.Authorization = `Bearer ${memoryToken}`;
  }
  const response = await fetch(url, { ...options, headers });
  const contentType = response.headers.get('content-type') || '';
  if (!response.ok) {
    let msg = `Erreur HTTP ${response.status}`;
    let code: string | undefined;
    if (contentType.includes('application/json')) {
      try {
        const body = (await response.json()) as { error?: string; code?: string };
        msg = body.error || msg;
        code = body.code;
      } catch {
        // ignore JSON parse error
      }
    }
    throw new ApiError(msg, response.status, code);
  }
  if (contentType.includes('application/json')) {
    return (await response.json()) as T;
  }
  return (await response.text()) as unknown as T;
}

export async function apiDownloadBlob(url: string): Promise<Blob> {
  const headers: Record<string, string> = {};
  if (memoryToken) headers.Authorization = `Bearer ${memoryToken}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new ApiError(`Téléchargement impossible (${res.status})`, res.status);
  return res.blob();
}
