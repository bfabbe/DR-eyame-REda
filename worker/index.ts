/**
 * Cloudflare Worker Entry Point — Dr Eyame Reda
 * Full native Cloudflare Workers + D1 + R2 + Web Crypto API backend.
 * Zero Node.js fs or crypto dependencies.
 */

import { ensureBootstrapped, loadWorkerAuth } from './db.ts';
import { handleAdminRoutes } from './routes_admin.ts';
import { handleClinicalRoutes } from './routes_clinical.ts';
import { jsonResponse, type Env, type WorkerRequestContext } from './types.ts';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // Serve static React PWA frontend assets for non-API requests
    if (!path.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    try {
      await ensureBootstrapped(env.DB);

      const auth = await loadWorkerAuth(env.DB, request);
      const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() || '';

      const ctx: WorkerRequestContext = {
        request,
        env,
        url,
        method: request.method.toUpperCase(),
        path,
        ip,
        auth,
      };

      const clinicalRes = await handleClinicalRoutes(ctx);
      if (clinicalRes) return clinicalRes;

      const adminRes = await handleAdminRoutes(ctx);
      if (adminRes) return adminRes;

      return jsonResponse({ error: 'Endpoint introuvable' }, 404);
    } catch (err) {
      console.error('[Worker Error]', err instanceof Error ? err.message : String(err));
      return jsonResponse({ error: 'Erreur interne du serveur' }, 500);
    }
  },
};
