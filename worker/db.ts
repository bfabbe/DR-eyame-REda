import { randomTokenBase64Url, sha256Hex } from './crypto.ts';
import { jsonResponse, type D1Database, type WorkerAuth, type WorkerRequestContext } from './types.ts';

export const DEFAULT_TENANT_ID = 'tenant-dr-eyame-reda';
export const DEFAULT_CLINIC_ID = 'clinic-dr-eyame-reda-main';

const ALL_PERMS = [
  'patients:read',
  'patients:write',
  'clinical:read',
  'clinical:write',
  'prescriptions:read',
  'prescriptions:write',
  'appointments:manage',
  'exams:read',
  'exams:write',
  'documents:manage',
  'invoices:manage',
  'finance:reports',
  'inventory:manage',
  'staff:manage',
  'settings:manage',
  'audit:read',
  'backup:manage',
];

const DEFAULT_MATRIX: Record<string, Record<string, number>> = {
  DOCTOR: Object.fromEntries(ALL_PERMS.map((p) => [p, 1])),
  SECRETARY: {
    'patients:read': 1,
    'patients:write': 1,
    'clinical:read': 0,
    'clinical:write': 0,
    'prescriptions:read': 0,
    'prescriptions:write': 0,
    'appointments:manage': 1,
    'exams:read': 0,
    'exams:write': 0,
    'documents:manage': 1,
    'invoices:manage': 1,
    'finance:reports': 0,
    'inventory:manage': 1,
    'staff:manage': 0,
    'settings:manage': 0,
    'audit:read': 0,
    'backup:manage': 0,
  },
  ADMINISTRATOR: {
    'patients:read': 0,
    'patients:write': 0,
    'clinical:read': 0,
    'clinical:write': 0,
    'prescriptions:read': 0,
    'prescriptions:write': 0,
    'appointments:manage': 0,
    'exams:read': 0,
    'exams:write': 0,
    'documents:manage': 0,
    'invoices:manage': 0,
    'finance:reports': 0,
    'inventory:manage': 1,
    'staff:manage': 1,
    'settings:manage': 1,
    'audit:read': 1,
    'backup:manage': 1,
  },
};

let bootstrapped = false;

export async function ensureBootstrapped(db: D1Database): Promise<void> {
  if (bootstrapped) return;
  const now = new Date().toISOString();

  const existingTenant = await db.prepare(`SELECT id FROM tenants WHERE id = ?`).bind(DEFAULT_TENANT_ID).first();
  if (!existingTenant) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO tenants (id, name, slug, country, currency, timezone, status, created_at, updated_at)
         VALUES (?, 'Dr Eyame Reda', 'dr-eyame-reda', 'MA', 'MAD', 'Africa/Casablanca', 'active', ?, ?)`
      )
      .bind(DEFAULT_TENANT_ID, now, now)
      .run();
  }

  const existingClinic = await db.prepare(`SELECT id FROM clinics WHERE id = ?`).bind(DEFAULT_CLINIC_ID).first();
  if (!existingClinic) {
    const defaultHours = JSON.stringify({
      mon: { open: true, start: '09:00', end: '18:00', breakStart: '13:00', breakEnd: '14:30' },
      tue: { open: true, start: '09:00', end: '18:00', breakStart: '13:00', breakEnd: '14:30' },
      wed: { open: true, start: '09:00', end: '18:00', breakStart: '13:00', breakEnd: '14:30' },
      thu: { open: true, start: '09:00', end: '18:00', breakStart: '13:00', breakEnd: '14:30' },
      fri: { open: true, start: '09:00', end: '18:00', breakStart: '12:30', breakEnd: '14:30' },
      sat: { open: true, start: '09:00', end: '13:00', breakStart: '', breakEnd: '' },
      sun: { open: false, start: '', end: '', breakStart: '', breakEnd: '' },
    });
    await db
      .prepare(
        `INSERT OR IGNORE INTO clinics (
          id, tenant_id, name, specialty, address, city, phone, email, inpe, ice, order_number,
          default_language, opening_hours_json, consultation_duration_min,
          default_consultation_fee_centimes, followup_fee_centimes, certificate_fee_centimes,
          created_at, updated_at
        ) VALUES (?, ?, 'Cabinet Dr. Eyame Reda', 'Médecine générale', '', '', '', '', '', '', '', 'fr', ?, 20, 20000, 15000, 15000, ?, ?)`
      )
      .bind(DEFAULT_CLINIC_ID, DEFAULT_TENANT_ID, defaultHours, now, now)
      .run();
  }

  const permCount = await db.prepare(`SELECT COUNT(*) as cnt FROM role_permissions WHERE tenant_id = ?`).bind(DEFAULT_TENANT_ID).first<{ cnt: number }>();
  if (!permCount || permCount.cnt === 0) {
    const stmts = [];
    for (const [role, perms] of Object.entries(DEFAULT_MATRIX)) {
      for (const [perm, allowed] of Object.entries(perms)) {
        stmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO role_permissions (tenant_id, role_code, permission_code, allowed, updated_at)
               VALUES (?, ?, ?, ?, ?)`
            )
            .bind(DEFAULT_TENANT_ID, role, perm, allowed, now)
        );
      }
    }
    if (stmts.length > 0) await db.batch(stmts);
  }

  bootstrapped = true;
}

export async function getPermissionsForRole(db: D1Database, tenantId: string, roleCode: string): Promise<string[]> {
  const { results } = await db
    .prepare(`SELECT permission_code FROM role_permissions WHERE tenant_id = ? AND role_code = ? AND allowed = 1`)
    .bind(tenantId, roleCode)
    .all<{ permission_code: string }>();
  return results.map((r) => r.permission_code);
}

export function extractBearer(request: Request): string {
  const h = request.headers.get('Authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

export async function createWorkerSession(
  db: D1Database,
  userId: string,
  tenantId: string,
  deviceLabel: string,
  ip: string,
  remember = false
): Promise<{ token: string; sessionId: string; expiresAt: string }> {
  const token = randomTokenBase64Url(32);
  const tokenHash = await sha256Hex(token);
  const sessionId = crypto.randomUUID();
  const now = new Date();
  const ms = remember ? 1000 * 60 * 60 * 24 * 14 : 1000 * 60 * 60 * 12;
  const expiresAt = new Date(now.getTime() + ms).toISOString();

  await db
    .prepare(
      `INSERT INTO sessions (id, tenant_id, user_id, token_hash, device_label, ip_address, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(sessionId, tenantId, userId, tokenHash, deviceLabel.slice(0, 120), ip.slice(0, 64), expiresAt, now.toISOString())
    .run();

  return { token, sessionId, expiresAt };
}

export async function loadWorkerAuth(db: D1Database, request: Request): Promise<WorkerAuth | null> {
  const token = extractBearer(request);
  if (!token || token.length < 16) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.id as session_id, s.expires_at, s.revoked_at,
              u.id as user_id, u.tenant_id, u.clinic_id, u.username, u.email, u.full_name, u.title,
              u.language, u.theme, u.status as user_status, ur.role_code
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
      email: string;
      full_name: string;
      title: string;
      language: 'fr' | 'ar' | 'en';
      theme: 'light' | 'dark';
      user_status: string;
      role_code: 'DOCTOR' | 'SECRETARY' | 'ADMINISTRATOR';
    }>();

  if (!row || row.revoked_at || row.user_status !== 'active') return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;

  const permissions = await getPermissionsForRole(db, row.tenant_id, row.role_code);
  return {
    sessionId: row.session_id,
    userId: row.user_id,
    tenantId: row.tenant_id,
    clinicId: row.clinic_id,
    username: row.username,
    email: row.email,
    fullName: row.full_name,
    title: row.title,
    roleCode: row.role_code,
    permissions,
    language: row.language || 'fr',
    theme: row.theme || 'light',
  };
}

export function requireWorkerAuth(ctx: WorkerRequestContext): Response | null {
  if (!ctx.auth) return jsonResponse({ error: 'Authentification requise', code: 'UNAUTHORIZED' }, 401);
  return null;
}

export function requireWorkerPerm(ctx: WorkerRequestContext, perm: string): Response | null {
  const err = requireWorkerAuth(ctx);
  if (err) return err;
  if (!ctx.auth!.permissions.includes(perm)) {
    return jsonResponse({ error: 'Accès refusé pour votre rôle', code: 'FORBIDDEN', required: perm }, 403);
  }
  return null;
}

export function requireWorkerDoctor(ctx: WorkerRequestContext): Response | null {
  const err = requireWorkerAuth(ctx);
  if (err) return err;
  if (ctx.auth!.roleCode !== 'DOCTOR') {
    return jsonResponse({ error: 'Action réservée exclusivement au médecin', code: 'FORBIDDEN' }, 403);
  }
  return null;
}

export async function logWorkerAudit(
  ctx: WorkerRequestContext,
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown> = {},
  override?: { tenantId?: string; userId?: string; userName?: string; roleCode?: string }
): Promise<void> {
  try {
    await ctx.env.DB.prepare(
      `INSERT INTO audit_logs (id, tenant_id, user_id, user_name, role_code, action, entity_type, entity_id, details_json, ip_address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        crypto.randomUUID(),
        override?.tenantId || ctx.auth?.tenantId || DEFAULT_TENANT_ID,
        override?.userId ?? ctx.auth?.userId ?? null,
        override?.userName ?? ctx.auth?.fullName ?? 'Anonyme',
        override?.roleCode ?? ctx.auth?.roleCode ?? '',
        action,
        entityType,
        entityId,
        JSON.stringify(details),
        ctx.ip.slice(0, 64),
        new Date().toISOString()
      )
      .run();
  } catch {
    // non-fatal audit error
  }
}

export async function nextWorkerSequence(
  db: D1Database,
  table: 'patients' | 'prescriptions' | 'invoices',
  prefix: string,
  tenantId: string
): Promise<string> {
  const year = new Date().getFullYear();
  const col = table === 'patients' ? 'patient_number' : table === 'prescriptions' ? 'prescription_number' : 'invoice_number';
  const row = await db.prepare(`SELECT COUNT(*) as cnt FROM ${table} WHERE tenant_id = ?`).bind(tenantId).first<{ cnt: number }>();
  let seq = (row?.cnt || 0) + 1;
  while (true) {
    const candidate = `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
    const exists = await db.prepare(`SELECT id FROM ${table} WHERE tenant_id = ? AND ${col} = ?`).bind(tenantId, candidate).first();
    if (!exists) return candidate;
    seq += 1;
  }
}
