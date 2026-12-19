import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { db } from './db.ts';

export interface AuthContext {
  sessionId: string;
  userId: string;
  tenantId: string;
  clinicId: string;
  username: string;
  email: string;
  fullName: string;
  title: string;
  roleCode: 'DOCTOR' | 'SECRETARY' | 'ADMINISTRATOR';
  permissions: string[];
  language: 'fr' | 'ar' | 'en';
  theme: 'light' | 'dark';
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

const SESSION_DURATION_MS = 1000 * 60 * 60 * 12; // 12 hours
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password: string, storedHash: string, storedSalt: string): boolean {
  try {
    const derived = crypto.scryptSync(password, storedSalt, 64);
    const stored = Buffer.from(storedHash, 'hex');
    if (derived.length !== stored.length) return false;
    return crypto.timingSafeEqual(derived, stored);
  } catch {
    return false;
  }
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function checkRateLimit(key: string, maxAttempts = 12, windowMs = 15 * 60 * 1000): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxAttempts) {
    return false;
  }
  entry.count += 1;
  return true;
}

export function resetRateLimit(key: string) {
  loginAttempts.delete(key);
}

export function getPermissionsForRole(tenantId: string, roleCode: string): string[] {
  const rows = db
    .prepare(
      `SELECT permission_code FROM role_permissions
       WHERE tenant_id = ? AND role_code = ? AND allowed = 1`
    )
    .all(tenantId, roleCode) as Array<{ permission_code: string }>;
  return rows.map((r) => r.permission_code);
}

export function createSession(
  userId: string,
  tenantId: string,
  deviceLabel: string,
  ipAddress: string,
  rememberLong = false
): { token: string; sessionId: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const sessionId = crypto.randomUUID();
  const now = new Date();
  const duration = rememberLong ? SESSION_DURATION_MS * 14 : SESSION_DURATION_MS;
  const expiresAt = new Date(now.getTime() + duration).toISOString();

  db.prepare(
    `INSERT INTO sessions (id, tenant_id, user_id, token_hash, device_label, ip_address, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(sessionId, tenantId, userId, tokenHash, deviceLabel.slice(0, 120), ipAddress.slice(0, 64), expiresAt, now.toISOString());

  return { token, sessionId, expiresAt };
}

export function loadAuthByToken(token: string): AuthContext | null {
  if (!token || token.length < 16) return null;
  const tokenHash = hashToken(token);
  const row = db
    .prepare(
      `SELECT s.id as session_id, s.expires_at, s.revoked_at,
              u.id as user_id, u.tenant_id, u.clinic_id, u.username, u.email, u.full_name, u.title,
              u.language, u.theme, u.status as user_status,
              ur.role_code
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN user_roles ur ON ur.user_id = u.id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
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
      }
    | undefined;

  if (!row) return null;
  if (row.revoked_at) return null;
  if (row.user_status !== 'active') return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;

  const permissions = getPermissionsForRole(row.tenant_id, row.role_code);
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

export function extractToken(req: Request): string {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return '';
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = extractToken(req);
  const auth = loadAuthByToken(token);
  if (!auth) {
    res.status(401).json({ error: 'Authentification requise', code: 'UNAUTHORIZED' });
    return;
  }
  req.auth = auth;
  next();
}

export function requirePermission(permission: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentification requise', code: 'UNAUTHORIZED' });
      return;
    }
    if (!req.auth.permissions.includes(permission)) {
      logAudit(req, 'ACCESS_DENIED', 'permission', permission, { role: req.auth.roleCode });
      res.status(403).json({ error: 'Accès refusé pour votre rôle', code: 'FORBIDDEN', required: permission });
      return;
    }
    next();
  };
}

export function requireDoctorOnly(req: Request, res: Response, next: NextFunction) {
  if (!req.auth) {
    res.status(401).json({ error: 'Authentification requise', code: 'UNAUTHORIZED' });
    return;
  }
  if (req.auth.roleCode !== 'DOCTOR') {
    logAudit(req, 'ACCESS_DENIED', 'doctor_only', req.path, { role: req.auth.roleCode });
    res.status(403).json({ error: 'Action réservée exclusivement au médecin', code: 'FORBIDDEN' });
    return;
  }
  next();
}

export function logAudit(
  req: Request,
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown> = {},
  override?: { tenantId: string; userId?: string; userName?: string; roleCode?: string }
) {
  try {
    const id = crypto.randomUUID();
    const tenantId = override?.tenantId || req.auth?.tenantId || 'tenant-dr-eyame-reda';
    const userId = override?.userId ?? req.auth?.userId ?? null;
    const userName = override?.userName ?? req.auth?.fullName ?? 'Anonyme';
    const roleCode = override?.roleCode ?? req.auth?.roleCode ?? '';
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || '';
    db.prepare(
      `INSERT INTO audit_logs (id, tenant_id, user_id, user_name, role_code, action, entity_type, entity_id, details_json, ip_address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, tenantId, userId, userName, roleCode, action, entityType, entityId, JSON.stringify(details), ip, new Date().toISOString());
  } catch {
    // Non-fatal audit write failure should not crash request
  }
}
