/**
 * Cloudflare Worker Entry Point — Dr Eyame Reda
 * Compatible with Cloudflare Workers runtime (Web Crypto API, D1, R2, no Node fs).
 *
 * Configure bindings in wrangler.toml before deploying:
 *   - DB (Cloudflare D1)
 *   - DOCUMENTS_BUCKET (Cloudflare R2 private bucket)
 *   - ASSETS (Frontend static build from ./dist)
 *   - SESSION_SECRET (Worker secret)
 */

interface Env {
  DB: D1DatabaseLike;
  DOCUMENTS_BUCKET: R2BucketLike;
  ASSETS: { fetch(request: Request): Promise<Response> };
  SESSION_SECRET?: string;
  APP_NAME: string;
}

interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

interface R2BucketLike {
  put(key: string, value: ArrayBuffer | ReadableStream | string, options?: { httpMetadata?: { contentType?: string } }): Promise<void>;
  get(key: string): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null>;
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: SECURITY_HEADERS });
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function authenticateBearer(request: Request, env: Env) {
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (token.length < 16) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT s.id as session_id, s.expires_at, s.revoked_at,
            u.id as user_id, u.tenant_id, u.clinic_id, u.username, u.full_name, u.status,
            ur.role_code
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN user_roles ur ON ur.user_id = u.id
     WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first<{
      session_id: string;
      expires_at: string;
      revoked_at: string | null;
      user_id: string;
      tenant_id: string;
      clinic_id: string;
      username: string;
      full_name: string;
      status: string;
      role_code: string;
    }>();

  if (!row || row.revoked_at || row.status !== 'active') return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Health check
    if (url.pathname === '/api/health') {
      return json({
        status: 'ok',
        app: env.APP_NAME || 'Dr Eyame Reda',
        runtime: 'cloudflare-workers',
        timezone: 'Africa/Casablanca',
      });
    }

    // Authenticated private R2 document download example
    const downloadMatch = url.pathname.match(/^\/api\/documents\/([^/]+)\/download$/);
    if (downloadMatch && request.method === 'GET') {
      const auth = await authenticateBearer(request, env);
      if (!auth) return json({ error: 'Unauthorized' }, 401);
      const doc = await env.DB.prepare(
        `SELECT storage_key, original_filename, mime_type, is_confidential FROM documents WHERE id = ? AND tenant_id = ?`
      )
        .bind(downloadMatch[1], auth.tenant_id)
        .first<{ storage_key: string; original_filename: string; mime_type: string; is_confidential: number }>();

      if (!doc || !doc.storage_key) return json({ error: 'Not found' }, 404);
      if (doc.is_confidential === 1 && auth.role_code !== 'DOCTOR') {
        return json({ error: 'Forbidden' }, 403);
      }
      const object = await env.DOCUMENTS_BUCKET.get(doc.storage_key);
      if (!object) return json({ error: 'Object not found in R2' }, 404);
      return new Response(object.body, {
        headers: {
          'Content-Type': doc.mime_type || 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${encodeURIComponent(doc.original_filename || 'document')}"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    }

    // Protected API routes require Cloudflare D1 deployment completion
    if (url.pathname.startsWith('/api/')) {
      const auth = await authenticateBearer(request, env);
      if (url.pathname === '/api/auth/setup-status') {
        const row = await env.DB.prepare(`SELECT COUNT(*) as cnt FROM users`).first<{ cnt: number }>();
        return json({ needsSetup: (row?.cnt || 0) === 0 });
      }
      if (!auth) return json({ error: 'Unauthorized' }, 401);
      return json(
        {
          message:
            'Cloudflare Worker skeleton active. Port all Express handlers from server/routes_clinical.ts and server/routes_admin.ts to Web Crypto + D1 prepared statements prior to production cutover.',
          user: { id: auth.user_id, roleCode: auth.role_code },
        },
        501
      );
    }

    // Static frontend SPA assets
    return env.ASSETS.fetch(request);
  },
};
