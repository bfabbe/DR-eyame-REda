import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const dbPath = path.resolve(process.env.DATABASE_PATH || './data/dr_eyame_reda.sqlite');
const docsDir = path.resolve(process.env.DOCUMENT_STORAGE_PATH || './data/documents');
const backupsDir = path.resolve(path.dirname(dbPath), 'backups');

fs.mkdirSync(path.dirname(dbPath), { recursive: true });
fs.mkdirSync(docsDir, { recursive: true });
fs.mkdirSync(backupsDir, { recursive: true });

export const DOCUMENT_STORAGE_ROOT = docsDir;
export const BACKUP_STORAGE_ROOT = backupsDir;

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export const DEFAULT_TENANT_ID = 'tenant-dr-eyame-reda';
export const DEFAULT_CLINIC_ID = 'clinic-dr-eyame-reda-main';

export function runMigrations() {
  const migrationsDir = path.resolve('./migrations');
  const files = ['0001_initial_schema.sql', '0002_seed_reference.sql'];
  for (const file of files) {
    const full = path.join(migrationsDir, file);
    if (fs.existsSync(full)) {
      const sql = fs.readFileSync(full, 'utf8');
      db.exec(sql);
    }
  }

  const now = new Date().toISOString();

  // Ensure primary tenant exists
  const tenant = db.prepare('SELECT id FROM tenants WHERE id = ?').get(DEFAULT_TENANT_ID);
  if (!tenant) {
    db.prepare(
      `INSERT INTO tenants (id, name, slug, country, currency, timezone, status, created_at, updated_at)
       VALUES (?, ?, ?, 'MA', 'MAD', 'Africa/Casablanca', 'active', ?, ?)`
    ).run(DEFAULT_TENANT_ID, 'Dr Eyame Reda', 'dr-eyame-reda', now, now);
  }

  // Ensure primary clinic exists (without inventing professional registration numbers)
  const clinic = db.prepare('SELECT id FROM clinics WHERE id = ?').get(DEFAULT_CLINIC_ID);
  if (!clinic) {
    const defaultHours = JSON.stringify({
      mon: { open: true, start: '09:00', end: '18:00', breakStart: '13:00', breakEnd: '14:30' },
      tue: { open: true, start: '09:00', end: '18:00', breakStart: '13:00', breakEnd: '14:30' },
      wed: { open: true, start: '09:00', end: '18:00', breakStart: '13:00', breakEnd: '14:30' },
      thu: { open: true, start: '09:00', end: '18:00', breakStart: '13:00', breakEnd: '14:30' },
      fri: { open: true, start: '09:00', end: '18:00', breakStart: '12:30', breakEnd: '14:30' },
      sat: { open: true, start: '09:00', end: '13:00', breakStart: '', breakEnd: '' },
      sun: { open: false, start: '', end: '', breakStart: '', breakEnd: '' },
    });
    db.prepare(
      `INSERT INTO clinics (
        id, tenant_id, name, specialty, address, city, phone, email, inpe, ice, order_number,
        default_language, opening_hours_json, consultation_duration_min,
        default_consultation_fee_centimes, followup_fee_centimes, certificate_fee_centimes,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, '', '', '', '', '', '', '', 'fr', ?, 20, 20000, 15000, 15000, ?, ?)`
    ).run(DEFAULT_CLINIC_ID, DEFAULT_TENANT_ID, 'Cabinet Dr. Eyame Reda', 'Médecine générale', defaultHours, now, now);
  }

  // Ensure default role permission matrix
  seedDefaultRolePermissions(DEFAULT_TENANT_ID, now);

  // If INITIAL_DOCTOR_PASSWORD is explicitly provided in environment and no doctor exists yet, create it
  const initialPassword = (process.env.INITIAL_DOCTOR_PASSWORD || '').trim();
  if (initialPassword.length >= 8) {
    const existingDoc = db
      .prepare(
        `SELECT u.id FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         WHERE u.tenant_id = ? AND ur.role_code = 'DOCTOR'`
      )
      .get(DEFAULT_TENANT_ID);
    if (!existingDoc) {
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = crypto.scryptSync(initialPassword, salt, 64).toString('hex');
      const userId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO users (
          id, tenant_id, clinic_id, username, email, full_name, title,
          password_hash, password_salt, language, theme, status, created_at, updated_at
        ) VALUES (?, ?, ?, 'eyame.reda', 'dr@eyamereda.ma', 'Dr. Eyame Reda', 'Médecin généraliste', ?, ?, 'fr', 'light', 'active', ?, ?)`
      ).run(userId, DEFAULT_TENANT_ID, DEFAULT_CLINIC_ID, hash, salt, now, now);
      db.prepare(
        `INSERT INTO user_roles (user_id, role_code, assigned_at) VALUES (?, 'DOCTOR', ?)`
      ).run(userId, now);
    }
  }
}

export function seedDefaultRolePermissions(tenantId: string, now: string) {
  const allPerms = [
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

  const matrix: Record<string, Record<string, number>> = {
    DOCTOR: Object.fromEntries(allPerms.map((p) => [p, 1])),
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

  const stmt = db.prepare(
    `INSERT OR IGNORE INTO role_permissions (tenant_id, role_code, permission_code, allowed, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const [role, perms] of Object.entries(matrix)) {
    for (const [perm, allowed] of Object.entries(perms)) {
      stmt.run(tenantId, role, perm, allowed, now);
    }
  }
}

export function nextSequence(table: 'patients' | 'prescriptions' | 'invoices', prefix: string, tenantId: string): string {
  const year = new Date().getFullYear();
  const col =
    table === 'patients'
      ? 'patient_number'
      : table === 'prescriptions'
      ? 'prescription_number'
      : 'invoice_number';
  const row = db
    .prepare(`SELECT COUNT(*) as cnt FROM ${table} WHERE tenant_id = ?`)
    .get(tenantId) as { cnt: number };
  let seq = (row?.cnt || 0) + 1;
  while (true) {
    const candidate = `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
    const exists = db
      .prepare(`SELECT id FROM ${table} WHERE tenant_id = ? AND ${col} = ?`)
      .get(tenantId, candidate);
    if (!exists) return candidate;
    seq += 1;
  }
}
