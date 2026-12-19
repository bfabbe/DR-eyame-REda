import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  checkRateLimit,
  createSession,
  hashPassword,
  hashToken,
  extractToken,
  logAudit,
  requireAuth,
  requireDoctorOnly,
  requirePermission,
  resetRateLimit,
  verifyPassword,
} from './auth.ts';
import { db, DEFAULT_CLINIC_ID, DEFAULT_TENANT_ID, nextSequence } from './db.ts';
import { getCasablancaMonthPrefix, getCasablancaToday, isValidUuidLike, sanitizeCsvCell } from './utils.ts';

const setupSchema = z.object({
  fullName: z.string().min(2).max(120).default('Dr. Eyame Reda'),
  username: z.string().min(3).max(60).regex(/^[a-zA-Z0-9._-]+$/),
  email: z.string().email().max(120),
  password: z.string().min(8).max(128),
  language: z.enum(['fr', 'ar', 'en']).default('fr'),
});

const loginSchema = z.object({
  identifier: z.string().min(2).max(120),
  password: z.string().min(1).max(128),
  remember: z.boolean().optional(),
  deviceLabel: z.string().max(100).optional(),
});

const patientSchema = z.object({
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80),
  dateOfBirth: z.string().min(4).max(20),
  gender: z.enum(['M', 'F']),
  phone: z.string().max(40).optional().default(''),
  email: z.string().max(120).optional().default(''),
  address: z.string().max(240).optional().default(''),
  city: z.string().max(80).optional().default(''),
  cin: z.string().max(30).optional().default(''),
  insuranceType: z.enum(['NONE', 'AMO', 'CNSS', 'CNOPS', 'PRIVATE', 'MUTUAL']).optional().default('NONE'),
  insuranceNumber: z.string().max(60).optional().default(''),
  bloodGroup: z.string().max(10).optional().default(''),
  notesAdmin: z.string().max(1000).optional().default(''),
  notesClinical: z.string().max(2000).optional().default(''),
  currentMedications: z.string().max(1000).optional().default(''),
  emergencyName: z.string().max(120).optional().default(''),
  emergencyPhone: z.string().max(40).optional().default(''),
  emergencyRelationship: z.string().max(60).optional().default(''),
  allergiesText: z.string().max(500).optional().default(''),
  conditionsText: z.string().max(500).optional().default(''),
  clientId: z.string().max(80).optional(),
});

const appointmentSchema = z.object({
  patientId: z.string().min(4).max(80),
  appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  durationMin: z.number().int().min(5).max(180).default(20),
  reason: z.string().max(240).optional().default(''),
  notes: z.string().max(1000).optional().default(''),
  priority: z.enum(['normal', 'urgent', 'followup']).optional().default('normal'),
  status: z
    .enum(['scheduled', 'confirmed', 'arrived', 'waiting', 'in_consultation', 'completed', 'cancelled', 'no_show'])
    .optional()
    .default('scheduled'),
  allowDuplicate: z.boolean().optional(),
});

const consultationSchema = z.object({
  patientId: z.string().min(4).max(80),
  appointmentId: z.string().max(80).optional().nullable(),
  consultedAt: z.string().optional(),
  reason: z.string().max(400).optional().default(''),
  symptoms: z.string().max(3000).optional().default(''),
  observations: z.string().max(3000).optional().default(''),
  bpSystolic: z.number().int().min(40).max(300).nullable().optional(),
  bpDiastolic: z.number().int().min(20).max(200).nullable().optional(),
  temperatureC: z.number().min(30).max(45).nullable().optional(),
  weightKg: z.number().min(0.5).max(400).nullable().optional(),
  heightCm: z.number().min(20).max(260).nullable().optional(),
  pulseBpm: z.number().int().min(20).max(250).nullable().optional(),
  spo2Pct: z.number().int().min(30).max(100).nullable().optional(),
  diagnosis: z.string().max(2000).optional().default(''),
  treatmentPlan: z.string().max(3000).optional().default(''),
  medicalNotes: z.string().max(4000).optional().default(''),
  followUpDate: z.string().max(20).optional().default(''),
});

const prescriptionSchema = z.object({
  patientId: z.string().min(4).max(80),
  consultationId: z.string().max(80).optional().nullable(),
  language: z.enum(['fr', 'ar', 'en']).optional().default('fr'),
  doctorNotes: z.string().max(2000).optional().default(''),
  items: z
    .array(
      z.object({
        medicationId: z.string().max(80).optional().nullable(),
        medicationName: z.string().min(1).max(200),
        dosage: z.string().max(120).optional().default(''),
        frequency: z.string().max(120).optional().default(''),
        duration: z.string().max(120).optional().default(''),
        quantity: z.string().max(80).optional().default(''),
        instructions: z.string().max(400).optional().default(''),
      })
    )
    .min(1),
});

export function registerClinicalRoutes(app: Express) {
  // ---------------- AUTH ----------------
  app.get('/api/auth/setup-status', (_req: Request, res: Response) => {
    const countRow = db.prepare('SELECT COUNT(*) as cnt FROM users WHERE tenant_id = ?').get(DEFAULT_TENANT_ID) as {
      cnt: number;
    };
    const clinic = db
      .prepare('SELECT name, specialty, city, default_language FROM clinics WHERE id = ?')
      .get(DEFAULT_CLINIC_ID) as Record<string, unknown> | undefined;
    res.json({
      needsSetup: (countRow?.cnt || 0) === 0,
      clinic: clinic || { name: 'Cabinet Dr. Eyame Reda', specialty: 'Médecine générale' },
    });
  });

  app.post('/api/auth/setup', (req: Request, res: Response) => {
    const existing = db.prepare('SELECT COUNT(*) as cnt FROM users WHERE tenant_id = ?').get(DEFAULT_TENANT_ID) as {
      cnt: number;
    };
    if ((existing?.cnt || 0) > 0) {
      res.status(409).json({ error: 'Le compte administrateur est déjà configuré.' });
      return;
    }
    const parsed = setupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Informations invalides', details: parsed.error.flatten() });
      return;
    }
    const { fullName, username, email, password, language } = parsed.data;
    const { hash, salt } = hashPassword(password);
    const userId = crypto.randomUUID();
    const now = new Date().toISOString();

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO users (
          id, tenant_id, clinic_id, username, email, full_name, title,
          password_hash, password_salt, language, theme, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'Médecin généraliste', ?, ?, ?, 'light', 'active', ?, ?)`
      ).run(userId, DEFAULT_TENANT_ID, DEFAULT_CLINIC_ID, username.toLowerCase(), email.toLowerCase(), fullName, hash, salt, language, now, now);

      db.prepare(`INSERT INTO user_roles (user_id, role_code, assigned_at) VALUES (?, 'DOCTOR', ?)`).run(userId, now);
    });
    tx();

    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || '';
    const session = createSession(userId, DEFAULT_TENANT_ID, req.headers['user-agent'] || 'Web', ip, false);

    logAudit(
      req,
      'INITIAL_SETUP',
      'user',
      userId,
      { username },
      { tenantId: DEFAULT_TENANT_ID, userId, userName: fullName, roleCode: 'DOCTOR' }
    );

    const permissions = (
      db
        .prepare(`SELECT permission_code FROM role_permissions WHERE tenant_id = ? AND role_code = 'DOCTOR' AND allowed = 1`)
        .all(DEFAULT_TENANT_ID) as Array<{ permission_code: string }>
    ).map((r) => r.permission_code);

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: userId,
        username: username.toLowerCase(),
        email: email.toLowerCase(),
        fullName,
        title: 'Médecin généraliste',
        roleCode: 'DOCTOR',
        permissions,
        language,
        theme: 'light',
      },
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || '';
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Identifiant et mot de passe requis' });
      return;
    }
    const identifier = parsed.data.identifier.trim().toLowerCase();
    const rateKey = `${ip}:${identifier}`;
    if (!checkRateLimit(rateKey, 12, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Trop de tentatives. Veuillez réessayer dans quelques minutes.' });
      return;
    }

    const user = db
      .prepare(
        `SELECT u.*, ur.role_code FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         WHERE u.tenant_id = ? AND (lower(u.username) = ? OR lower(u.email) = ?)`
      )
      .get(DEFAULT_TENANT_ID, identifier, identifier) as
      | {
          id: string;
          tenant_id: string;
          clinic_id: string;
          username: string;
          email: string;
          full_name: string;
          title: string;
          password_hash: string;
          password_salt: string;
          language: 'fr' | 'ar' | 'en';
          theme: 'light' | 'dark';
          status: string;
          failed_attempts: number;
          locked_until: string | null;
          role_code: 'DOCTOR' | 'SECRETARY' | 'ADMINISTRATOR';
        }
      | undefined;

    if (!user || user.status !== 'active') {
      res.status(401).json({ error: 'Identifiants incorrects' });
      return;
    }
    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      res.status(423).json({ error: 'Compte temporairement verrouillé suite à plusieurs échecs.' });
      return;
    }

    if (!verifyPassword(parsed.data.password, user.password_hash, user.password_salt)) {
      const nextAttempts = (user.failed_attempts || 0) + 1;
      const lockedUntil = nextAttempts >= 8 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      db.prepare(`UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?`).run(
        nextAttempts,
        lockedUntil,
        new Date().toISOString(),
        user.id
      );
      logAudit(req, 'LOGIN_FAILED', 'user', user.id, { identifier }, { tenantId: user.tenant_id, userName: identifier });
      res.status(401).json({ error: 'Identifiants incorrects' });
      return;
    }

    resetRateLimit(rateKey);
    const now = new Date().toISOString();
    db.prepare(`UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?`).run(
      now,
      now,
      user.id
    );

    const session = createSession(
      user.id,
      user.tenant_id,
      parsed.data.deviceLabel || req.headers['user-agent'] || 'Web Browser',
      ip,
      Boolean(parsed.data.remember)
    );

    const permissions = (
      db
        .prepare(`SELECT permission_code FROM role_permissions WHERE tenant_id = ? AND role_code = ? AND allowed = 1`)
        .all(user.tenant_id, user.role_code) as Array<{ permission_code: string }>
    ).map((r) => r.permission_code);

    logAudit(
      req,
      'LOGIN_SUCCESS',
      'user',
      user.id,
      { role: user.role_code },
      { tenantId: user.tenant_id, userId: user.id, userName: user.full_name, roleCode: user.role_code }
    );

    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        fullName: user.full_name,
        title: user.title,
        roleCode: user.role_code,
        permissions,
        language: user.language || 'fr',
        theme: user.theme || 'light',
      },
    });
  });

  app.post('/api/auth/forgot-password', (_req: Request, res: Response) => {
    res.json({
      message:
        'Pour des raisons de sécurité médicale, la réinitialisation du mot de passe doit être effectuée par le médecin titulaire ou l’administrateur système via la gestion du personnel.',
    });
  });

  app.post('/api/auth/logout', requireAuth, (req: Request, res: Response) => {
    const token = extractToken(req);
    if (token) {
      db.prepare(`UPDATE sessions SET revoked_at = ? WHERE token_hash = ?`).run(new Date().toISOString(), hashToken(token));
    }
    logAudit(req, 'LOGOUT', 'session', req.auth!.sessionId);
    res.json({ ok: true });
  });

  app.post('/api/auth/refresh', requireAuth, (req: Request, res: Response) => {
    const newExpiry = new Date(Date.now() + 1000 * 60 * 60 * 12).toISOString();
    db.prepare(`UPDATE sessions SET expires_at = ? WHERE id = ?`).run(newExpiry, req.auth!.sessionId);
    res.json({ ok: true, expiresAt: newExpiry });
  });

  app.get('/api/auth/me', requireAuth, (req: Request, res: Response) => {
    res.json({
      user: {
        id: req.auth!.userId,
        username: req.auth!.username,
        email: req.auth!.email,
        fullName: req.auth!.fullName,
        title: req.auth!.title,
        roleCode: req.auth!.roleCode,
        permissions: req.auth!.permissions,
        language: req.auth!.language,
        theme: req.auth!.theme,
      },
    });
  });

  app.patch('/api/auth/preferences', requireAuth, (req: Request, res: Response) => {
    const schema = z.object({
      language: z.enum(['fr', 'ar', 'en']).optional(),
      theme: z.enum(['light', 'dark']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Préférences invalides' });
      return;
    }
    if (parsed.data.language) {
      db.prepare(`UPDATE users SET language = ?, updated_at = ? WHERE id = ?`).run(
        parsed.data.language,
        new Date().toISOString(),
        req.auth!.userId
      );
    }
    if (parsed.data.theme) {
      db.prepare(`UPDATE users SET theme = ?, updated_at = ? WHERE id = ?`).run(
        parsed.data.theme,
        new Date().toISOString(),
        req.auth!.userId
      );
    }
    res.json({ ok: true });
  });

  // ---------------- DASHBOARD ----------------
  app.get('/api/dashboard', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const today = getCasablancaToday();
    const monthPrefix = getCasablancaMonthPrefix();
    const perms = new Set(req.auth!.permissions);

    const totalPatients = perms.has('patients:read')
      ? (db.prepare(`SELECT COUNT(*) as cnt FROM patients WHERE tenant_id = ? AND status = 'active'`).get(tenantId) as { cnt: number }).cnt
      : 0;
    const newPatientsMonth = perms.has('patients:read')
      ? (
          db
            .prepare(`SELECT COUNT(*) as cnt FROM patients WHERE tenant_id = ? AND status = 'active' AND substr(created_at, 1, 7) = ?`)
            .get(tenantId, monthPrefix) as { cnt: number }
        ).cnt
      : 0;

    const todayAppointments = perms.has('appointments:manage')
      ? (
          db
            .prepare(`SELECT COUNT(*) as cnt FROM appointments WHERE tenant_id = ? AND appointment_date = ? AND status != 'cancelled'`)
            .get(tenantId, today) as { cnt: number }
        ).cnt
      : 0;

    const waitingPatients = perms.has('appointments:manage')
      ? (
          db
            .prepare(`SELECT COUNT(*) as cnt FROM waiting_queue WHERE tenant_id = ? AND queue_date = ? AND status = 'waiting'`)
            .get(tenantId, today) as { cnt: number }
        ).cnt
      : 0;

    const completedConsultations = perms.has('clinical:read')
      ? (
          db
            .prepare(`SELECT COUNT(*) as cnt FROM consultations WHERE tenant_id = ? AND status = 'finalized' AND substr(consulted_at, 1, 10) = ?`)
            .get(tenantId, today) as { cnt: number }
        ).cnt
      : 0;

    const unpaidInvoices = perms.has('invoices:manage')
      ? (
          db
            .prepare(`SELECT COUNT(*) as cnt, COALESCE(SUM(balance_centimes), 0) as total FROM invoices WHERE tenant_id = ? AND status IN ('unpaid', 'partial')`)
            .get(tenantId) as { cnt: number; total: number }
        )
      : { cnt: 0, total: 0 };

    const dailyRevenue = perms.has('invoices:manage') || perms.has('finance:reports')
      ? (
          db
            .prepare(`SELECT COALESCE(SUM(amount_centimes), 0) as total FROM payments WHERE tenant_id = ? AND substr(paid_at, 1, 10) = ?`)
            .get(tenantId, today) as { total: number }
        ).total
      : 0;

    const monthlyRevenue = perms.has('finance:reports')
      ? (
          db
            .prepare(`SELECT COALESCE(SUM(amount_centimes), 0) as total FROM payments WHERE tenant_id = ? AND substr(paid_at, 1, 7) = ?`)
            .get(tenantId, monthPrefix) as { total: number }
        ).total
      : 0;

    const todaySchedule = perms.has('appointments:manage')
      ? db
          .prepare(
            `SELECT a.id, a.start_time, a.duration_min, a.reason, a.status, a.priority,
                    p.id as patient_id, p.first_name, p.last_name, p.patient_number
             FROM appointments a
             JOIN patients p ON p.id = a.patient_id
             WHERE a.tenant_id = ? AND a.appointment_date = ?
             ORDER BY a.start_time ASC LIMIT 12`
          )
          .all(tenantId, today)
      : [];

    const waitingList = perms.has('appointments:manage')
      ? db
          .prepare(
            `SELECT w.id, w.arrived_at, w.position, w.priority, w.status, w.reason_short,
                    p.id as patient_id, p.first_name, p.last_name, p.patient_number
             FROM waiting_queue w
             JOIN patients p ON p.id = w.patient_id
             WHERE w.tenant_id = ? AND w.queue_date = ? AND w.status IN ('waiting', 'in_consultation')
             ORDER BY w.position ASC LIMIT 12`
          )
          .all(tenantId, today)
      : [];

    const recentPatients = perms.has('patients:read')
      ? db
          .prepare(
            `SELECT id, patient_number, first_name, last_name, phone, gender, date_of_birth, created_at, last_visit_at
             FROM patients WHERE tenant_id = ? AND status = 'active'
             ORDER BY created_at DESC LIMIT 6`
          )
          .all(tenantId)
      : [];

    const recentConsultations = perms.has('clinical:read')
      ? db
          .prepare(
            `SELECT c.id, c.consulted_at, c.reason, c.diagnosis, c.status,
                    p.id as patient_id, p.first_name, p.last_name, p.patient_number
             FROM consultations c
             JOIN patients p ON p.id = c.patient_id
             WHERE c.tenant_id = ?
             ORDER BY c.consulted_at DESC LIMIT 6`
          )
          .all(tenantId)
      : [];

    const recentActivities = perms.has('audit:read')
      ? db
          .prepare(
            `SELECT id, user_name, action, entity_type, created_at
             FROM audit_logs WHERE tenant_id = ?
             ORDER BY created_at DESC LIMIT 8`
          )
          .all(tenantId)
      : [];

    const unreadNotifications = db
      .prepare(`SELECT id, category, title, message, created_at FROM notifications WHERE tenant_id = ? AND is_read = 0 ORDER BY created_at DESC LIMIT 6`)
      .all(tenantId);

    // 7-day revenue and appointment/consultation chart data from real database records
    const chartDays: Array<{ date: string; revenueMad: number; appointments: number; consultations: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dayStr = d.toISOString().slice(0, 10);
      const rev = perms.has('finance:reports')
        ? (db.prepare(`SELECT COALESCE(SUM(amount_centimes), 0) as total FROM payments WHERE tenant_id = ? AND substr(paid_at, 1, 10) = ?`).get(tenantId, dayStr) as { total: number }).total
        : 0;
      const appts = perms.has('appointments:manage')
        ? (db.prepare(`SELECT COUNT(*) as cnt FROM appointments WHERE tenant_id = ? AND appointment_date = ? AND status != 'cancelled'`).get(tenantId, dayStr) as { cnt: number }).cnt
        : 0;
      const cons = perms.has('clinical:read')
        ? (db.prepare(`SELECT COUNT(*) as cnt FROM consultations WHERE tenant_id = ? AND substr(consulted_at, 1, 10) = ?`).get(tenantId, dayStr) as { cnt: number }).cnt
        : 0;
      chartDays.push({
        date: dayStr.slice(5),
        revenueMad: Math.round(rev) / 100,
        appointments: appts,
        consultations: cons,
      });
    }

    res.json({
      today,
      kpis: {
        totalPatients,
        newPatientsMonth,
        todayAppointments,
        waitingPatients,
        completedConsultations,
        unpaidInvoicesCount: unpaidInvoices.cnt,
        unpaidInvoicesCentimes: unpaidInvoices.total,
        dailyRevenueCentimes: dailyRevenue,
        monthlyRevenueCentimes: monthlyRevenue,
      },
      todaySchedule,
      waitingList,
      recentPatients,
      recentConsultations,
      recentActivities,
      notifications: unreadNotifications,
      chartDays,
    });
  });

  // ---------------- PATIENTS ----------------
  app.get('/api/patients', requireAuth, requirePermission('patients:read'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const search = String(req.query.search || '').trim();
    const status = String(req.query.status || 'active');
    const insurance = String(req.query.insurance || '');
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 25)));
    const offset = (page - 1) * pageSize;

    const where: string[] = ['tenant_id = ?'];
    const params: unknown[] = [tenantId];

    if (status !== 'all') {
      where.push('status = ?');
      params.push(status);
    }
    if (insurance && insurance !== 'ALL') {
      where.push('insurance_type = ?');
      params.push(insurance);
    }
    if (search) {
      where.push('(lower(first_name) LIKE ? OR lower(last_name) LIKE ? OR lower(patient_number) LIKE ? OR phone LIKE ? OR lower(cin) LIKE ?)');
      const like = `%${search.toLowerCase()}%`;
      params.push(like, like, like, `%${search}%`, like);
    }

    const whereSql = where.join(' AND ');
    const total = (db.prepare(`SELECT COUNT(*) as cnt FROM patients WHERE ${whereSql}`).get(...params) as { cnt: number }).cnt;
    const canSeeClinical = req.auth!.permissions.includes('clinical:read');

    const rows = db
      .prepare(
        `SELECT id, patient_number, first_name, last_name, date_of_birth, gender, phone, email, city,
                insurance_type, insurance_number, blood_group, status, last_visit_at, created_at, updated_at, revision
         FROM patients
         WHERE ${whereSql}
         ORDER BY last_name ASC, first_name ASC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    // Attach allergy alert flag ONLY when user can read clinical data
    const enriched = rows.map((row) => {
      if (!canSeeClinical) return { ...row, allergyCount: 0, allergies: [] };
      const allergies = db
        .prepare(`SELECT id, substance, severity FROM patient_allergies WHERE tenant_id = ? AND patient_id = ?`)
        .all(tenantId, String(row.id));
      return { ...row, allergyCount: allergies.length, allergies };
    });

    res.json({ items: enriched, total, page, pageSize });
  });

  app.get('/api/patients/duplicates', requireAuth, requirePermission('patients:read'), (req: Request, res: Response) => {
    const firstName = String(req.query.firstName || '').trim().toLowerCase();
    const lastName = String(req.query.lastName || '').trim().toLowerCase();
    const dob = String(req.query.dateOfBirth || '').trim();
    const phone = String(req.query.phone || '').trim();

    if (!lastName && !phone) {
      res.json({ matches: [] });
      return;
    }

    const matches = db
      .prepare(
        `SELECT id, patient_number, first_name, last_name, date_of_birth, phone
         FROM patients
         WHERE tenant_id = ? AND status = 'active'
           AND (
             (lower(first_name) = ? AND lower(last_name) = ?)
             OR (lower(last_name) = ? AND date_of_birth = ? AND ? != '')
             OR (phone = ? AND ? != '')
           )
         LIMIT 5`
      )
      .all(req.auth!.tenantId, firstName, lastName, lastName, dob, dob, phone, phone);

    res.json({ matches });
  });

  app.post('/api/patients', requireAuth, requirePermission('patients:write'), (req: Request, res: Response) => {
    const parsed = patientSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Données patient invalides', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    const tenantId = req.auth!.tenantId;
    const canWriteClinical = req.auth!.permissions.includes('clinical:write');
    const id = d.clientId && isValidUuidLike(d.clientId) ? d.clientId : crypto.randomUUID();
    const patientNumber = nextSequence('patients', 'PAT', tenantId);
    const now = new Date().toISOString();

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO patients (
          id, tenant_id, clinic_id, patient_number, first_name, last_name, date_of_birth, gender,
          phone, email, address, city, cin, insurance_type, insurance_number, blood_group, status,
          notes_admin, notes_clinical, current_medications, revision, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, 1, ?, ?, ?)`
      ).run(
        id,
        tenantId,
        req.auth!.clinicId,
        patientNumber,
        d.firstName.trim(),
        d.lastName.trim(),
        d.dateOfBirth,
        d.gender,
        d.phone.trim(),
        d.email.trim(),
        d.address.trim(),
        d.city.trim(),
        d.cin.trim(),
        d.insuranceType,
        d.insuranceNumber.trim(),
        d.bloodGroup.trim(),
        d.notesAdmin.trim(),
        canWriteClinical ? d.notesClinical.trim() : '',
        canWriteClinical ? d.currentMedications.trim() : '',
        req.auth!.userId,
        now,
        now
      );

      if (d.emergencyPhone.trim() && d.emergencyName.trim()) {
        db.prepare(
          `INSERT INTO patient_contacts (id, tenant_id, patient_id, name, relationship, phone, is_emergency, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
        ).run(crypto.randomUUID(), tenantId, id, d.emergencyName.trim(), d.emergencyRelationship.trim(), d.emergencyPhone.trim(), now);
      }

      if (canWriteClinical && d.allergiesText.trim()) {
        for (const item of d.allergiesText.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean)) {
          db.prepare(
            `INSERT INTO patient_allergies (id, tenant_id, patient_id, substance, severity, recorded_by, created_at)
             VALUES (?, ?, ?, ?, 'moderate', ?, ?)`
          ).run(crypto.randomUUID(), tenantId, id, item, req.auth!.userId, now);
        }
      }

      if (canWriteClinical && d.conditionsText.trim()) {
        for (const item of d.conditionsText.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean)) {
          db.prepare(
            `INSERT INTO patient_conditions (id, tenant_id, patient_id, name, status, created_at)
             VALUES (?, ?, ?, ?, 'active', ?)`
          ).run(crypto.randomUUID(), tenantId, id, item, now);
        }
      }
    });
    tx();

    logAudit(req, 'PATIENT_CREATED', 'patient', id, { patientNumber });
    const created = db.prepare('SELECT * FROM patients WHERE id = ? AND tenant_id = ?').get(id, tenantId);
    res.status(201).json(created);
  });

  app.get('/api/patients/:id', requireAuth, requirePermission('patients:read'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const patientId = req.params.id;
    const patient = db.prepare('SELECT * FROM patients WHERE id = ? AND tenant_id = ?').get(patientId, tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!patient) {
      res.status(404).json({ error: 'Patient introuvable' });
      return;
    }

    const canClinical = req.auth!.permissions.includes('clinical:read');
    const canRx = req.auth!.permissions.includes('prescriptions:read');
    const canExams = req.auth!.permissions.includes('exams:read');
    const canInvoices = req.auth!.permissions.includes('invoices:manage') || req.auth!.permissions.includes('finance:reports');

    // Redact confidential clinical fields for secretary
    if (!canClinical) {
      patient.notes_clinical = '';
      patient.current_medications = '';
    }

    const contacts = db.prepare('SELECT * FROM patient_contacts WHERE tenant_id = ? AND patient_id = ?').all(tenantId, patientId);
    const allergies = canClinical
      ? db.prepare('SELECT * FROM patient_allergies WHERE tenant_id = ? AND patient_id = ? ORDER BY created_at DESC').all(tenantId, patientId)
      : [];
    const conditions = canClinical
      ? db.prepare('SELECT * FROM patient_conditions WHERE tenant_id = ? AND patient_id = ? ORDER BY created_at DESC').all(tenantId, patientId)
      : [];
    const history = canClinical
      ? db.prepare('SELECT * FROM patient_history WHERE tenant_id = ? AND patient_id = ? ORDER BY event_date DESC, created_at DESC').all(tenantId, patientId)
      : [];
    const appointments = db
      .prepare('SELECT * FROM appointments WHERE tenant_id = ? AND patient_id = ? ORDER BY appointment_date DESC, start_time DESC LIMIT 30')
      .all(tenantId, patientId);
    const consultations = canClinical
      ? db.prepare('SELECT * FROM consultations WHERE tenant_id = ? AND patient_id = ? ORDER BY consulted_at DESC').all(tenantId, patientId)
      : [];
    const prescriptions = canRx
      ? db.prepare('SELECT * FROM prescriptions WHERE tenant_id = ? AND patient_id = ? ORDER BY created_at DESC').all(tenantId, patientId)
      : [];
    const examinations = canExams
      ? db.prepare('SELECT * FROM examination_orders WHERE tenant_id = ? AND patient_id = ? ORDER BY requested_date DESC').all(tenantId, patientId)
      : [];
    const documents = db
      .prepare(
        canClinical
          ? 'SELECT * FROM documents WHERE tenant_id = ? AND patient_id = ? ORDER BY created_at DESC'
          : 'SELECT * FROM documents WHERE tenant_id = ? AND patient_id = ? AND is_confidential = 0 ORDER BY created_at DESC'
      )
      .all(tenantId, patientId);
    const invoices = canInvoices
      ? db.prepare('SELECT * FROM invoices WHERE tenant_id = ? AND patient_id = ? ORDER BY issue_date DESC').all(tenantId, patientId)
      : [];
    const payments = canInvoices
      ? db.prepare('SELECT * FROM payments WHERE tenant_id = ? AND patient_id = ? ORDER BY paid_at DESC').all(tenantId, patientId)
      : [];

    res.json({
      patient,
      contacts,
      allergies,
      conditions,
      history,
      appointments,
      consultations,
      prescriptions,
      examinations,
      documents,
      invoices,
      payments,
      access: { canClinical, canRx, canExams, canInvoices },
    });
  });

  app.put('/api/patients/:id', requireAuth, requirePermission('patients:write'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const patientId = req.params.id;
    const existing = db.prepare('SELECT * FROM patients WHERE id = ? AND tenant_id = ?').get(patientId, tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Patient introuvable' });
      return;
    }
    const parsed = patientSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Données invalides', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    const canClinical = req.auth!.permissions.includes('clinical:write');
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE patients SET
        first_name = ?, last_name = ?, date_of_birth = ?, gender = ?,
        phone = ?, email = ?, address = ?, city = ?, cin = ?,
        insurance_type = ?, insurance_number = ?, blood_group = ?,
        notes_admin = ?, notes_clinical = ?, current_medications = ?,
        revision = revision + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(
      d.firstName ?? existing.first_name,
      d.lastName ?? existing.last_name,
      d.dateOfBirth ?? existing.date_of_birth,
      d.gender ?? existing.gender,
      d.phone ?? existing.phone,
      d.email ?? existing.email,
      d.address ?? existing.address,
      d.city ?? existing.city,
      d.cin ?? existing.cin,
      d.insuranceType ?? existing.insurance_type,
      d.insuranceNumber ?? existing.insurance_number,
      d.bloodGroup ?? existing.blood_group,
      d.notesAdmin ?? existing.notes_admin,
      canClinical ? (d.notesClinical ?? existing.notes_clinical) : existing.notes_clinical,
      canClinical ? (d.currentMedications ?? existing.current_medications) : existing.current_medications,
      now,
      patientId,
      tenantId
    );
    logAudit(req, 'PATIENT_UPDATED', 'patient', patientId);
    res.json(db.prepare('SELECT * FROM patients WHERE id = ? AND tenant_id = ?').get(patientId, tenantId));
  });

  app.delete('/api/patients/:id', requireAuth, requireDoctorOnly, (req: Request, res: Response) => {
    const now = new Date().toISOString();
    db.prepare(`UPDATE patients SET status = 'archived', revision = revision + 1, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(
      now,
      req.params.id,
      req.auth!.tenantId
    );
    logAudit(req, 'PATIENT_ARCHIVED', 'patient', req.params.id);
    res.json({ ok: true });
  });

  // Patient clinical sub-records
  app.post('/api/patients/:id/allergies', requireAuth, requirePermission('clinical:write'), (req: Request, res: Response) => {
    const schema = z.object({
      substance: z.string().min(1).max(150),
      severity: z.enum(['mild', 'moderate', 'severe']).default('moderate'),
      reaction: z.string().max(300).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Allergie invalide' });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO patient_allergies (id, tenant_id, patient_id, substance, severity, reaction, recorded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.auth!.tenantId, req.params.id, parsed.data.substance, parsed.data.severity, parsed.data.reaction, req.auth!.userId, new Date().toISOString());
    logAudit(req, 'ALLERGY_ADDED', 'patient_allergy', id, { patientId: req.params.id });
    res.status(201).json({ id, ...parsed.data });
  });

  app.delete('/api/patients/:id/allergies/:allergyId', requireAuth, requireDoctorOnly, (req: Request, res: Response) => {
    db.prepare(`DELETE FROM patient_allergies WHERE id = ? AND patient_id = ? AND tenant_id = ?`).run(
      req.params.allergyId,
      req.params.id,
      req.auth!.tenantId
    );
    logAudit(req, 'ALLERGY_REMOVED', 'patient_allergy', req.params.allergyId);
    res.json({ ok: true });
  });

  app.post('/api/patients/:id/history', requireAuth, requirePermission('clinical:write'), (req: Request, res: Response) => {
    const schema = z.object({
      category: z.enum(['medical', 'surgical', 'family', 'social', 'vaccination']),
      title: z.string().min(1).max(200),
      eventDate: z.string().max(30).optional().default(''),
      details: z.string().max(1000).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Antécédent invalide' });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO patient_history (id, tenant_id, patient_id, category, title, event_date, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.auth!.tenantId, req.params.id, parsed.data.category, parsed.data.title, parsed.data.eventDate, parsed.data.details, new Date().toISOString());
    logAudit(req, 'HISTORY_ADDED', 'patient_history', id, { patientId: req.params.id });
    res.status(201).json({ id, ...parsed.data });
  });

  app.post('/api/patients/:id/conditions', requireAuth, requirePermission('clinical:write'), (req: Request, res: Response) => {
    const schema = z.object({
      name: z.string().min(1).max(200),
      onsetDate: z.string().max(30).optional().default(''),
      status: z.enum(['active', 'controlled', 'resolved']).default('active'),
      notes: z.string().max(500).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Pathologie chronique invalide' });
      return;
    }
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO patient_conditions (id, tenant_id, patient_id, name, onset_date, status, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.auth!.tenantId, req.params.id, parsed.data.name, parsed.data.onsetDate, parsed.data.status, parsed.data.notes, new Date().toISOString());
    logAudit(req, 'CONDITION_ADDED', 'patient_condition', id, { patientId: req.params.id });
    res.status(201).json({ id, ...parsed.data });
  });

  // ---------------- APPOINTMENTS ----------------
  app.get('/api/appointments', requireAuth, requirePermission('appointments:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    const status = String(req.query.status || '');
    const search = String(req.query.search || '').trim();

    const where: string[] = ['a.tenant_id = ?'];
    const params: unknown[] = [tenantId];

    if (from) {
      where.push('a.appointment_date >= ?');
      params.push(from);
    }
    if (to) {
      where.push('a.appointment_date <= ?');
      params.push(to);
    }
    if (status && status !== 'all') {
      where.push('a.status = ?');
      params.push(status);
    }
    if (search) {
      where.push('(lower(p.first_name) LIKE ? OR lower(p.last_name) LIKE ? OR lower(a.reason) LIKE ? OR p.phone LIKE ?)');
      const like = `%${search.toLowerCase()}%`;
      params.push(like, like, like, `%${search}%`);
    }

    const rows = db
      .prepare(
        `SELECT a.*, p.first_name, p.last_name, p.patient_number, p.phone
         FROM appointments a
         JOIN patients p ON p.id = a.patient_id
         WHERE ${where.join(' AND ')}
         ORDER BY a.appointment_date ASC, a.start_time ASC`
      )
      .all(...params);
    res.json({ items: rows });
  });

  app.post('/api/appointments', requireAuth, requirePermission('appointments:manage'), (req: Request, res: Response) => {
    const parsed = appointmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Rendez-vous invalide', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    const tenantId = req.auth!.tenantId;

    if (!d.allowDuplicate) {
      const conflict = db
        .prepare(
          `SELECT id, start_time FROM appointments
           WHERE tenant_id = ? AND appointment_date = ? AND start_time = ? AND status NOT IN ('cancelled', 'no_show')`
        )
        .get(tenantId, d.appointmentDate, d.startTime);
      if (conflict) {
        res.status(409).json({
          error: 'Un rendez-vous existe déjà sur ce créneau horaire.',
          code: 'SLOT_CONFLICT',
        });
        return;
      }
    }

    const doctorRow = db
      .prepare(
        `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
         WHERE u.tenant_id = ? AND ur.role_code = 'DOCTOR' LIMIT 1`
      )
      .get(tenantId) as { id: string } | undefined;

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO appointments (
        id, tenant_id, clinic_id, patient_id, doctor_id, appointment_date, start_time,
        duration_min, reason, notes, status, priority, revision, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    ).run(
      id,
      tenantId,
      req.auth!.clinicId,
      d.patientId,
      doctorRow?.id || req.auth!.userId,
      d.appointmentDate,
      d.startTime,
      d.durationMin,
      d.reason,
      d.notes,
      d.status,
      d.priority,
      req.auth!.userId,
      now,
      now
    );

    logAudit(req, 'APPOINTMENT_CREATED', 'appointment', id, { date: d.appointmentDate, time: d.startTime });
    res.status(201).json(db.prepare('SELECT * FROM appointments WHERE id = ?').get(id));
  });

  app.put('/api/appointments/:id', requireAuth, requirePermission('appointments:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const existing = db.prepare('SELECT * FROM appointments WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Rendez-vous introuvable' });
      return;
    }
    const parsed = appointmentSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Données invalides' });
      return;
    }
    const d = parsed.data;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE appointments SET
        appointment_date = ?, start_time = ?, duration_min = ?, reason = ?, notes = ?,
        status = ?, priority = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(
      d.appointmentDate ?? existing.appointment_date,
      d.startTime ?? existing.start_time,
      d.durationMin ?? existing.duration_min,
      d.reason ?? existing.reason,
      d.notes ?? existing.notes,
      d.status ?? existing.status,
      d.priority ?? existing.priority,
      now,
      req.params.id,
      tenantId
    );

    // Automatically enqueue patient in waiting room when marked arrived/waiting
    if ((d.status === 'arrived' || d.status === 'waiting') && existing.status !== 'waiting' && existing.status !== 'arrived') {
      const today = getCasablancaToday();
      const existsInQueue = db
        .prepare(`SELECT id FROM waiting_queue WHERE tenant_id = ? AND appointment_id = ? AND status IN ('waiting', 'in_consultation')`)
        .get(tenantId, req.params.id);
      if (!existsInQueue) {
        const maxPos = (
          db.prepare(`SELECT COALESCE(MAX(position), 0) as m FROM waiting_queue WHERE tenant_id = ? AND queue_date = ?`).get(tenantId, today) as { m: number }
        ).m;
        db.prepare(
          `INSERT INTO waiting_queue (id, tenant_id, clinic_id, appointment_id, patient_id, queue_date, arrived_at, position, priority, status, reason_short, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          tenantId,
          req.auth!.clinicId,
          req.params.id,
          existing.patient_id,
          today,
          now,
          maxPos + 1,
          d.priority ?? existing.priority,
          String(d.reason ?? existing.reason ?? '').slice(0, 80),
          now,
          now
        );
      }
    }

    logAudit(req, 'APPOINTMENT_UPDATED', 'appointment', req.params.id, { status: d.status });
    res.json(db.prepare('SELECT * FROM appointments WHERE id = ?').get(req.params.id));
  });

  app.delete('/api/appointments/:id', requireAuth, requirePermission('appointments:manage'), (req: Request, res: Response) => {
    db.prepare(`UPDATE appointments SET status = 'cancelled', revision = revision + 1, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(
      new Date().toISOString(),
      req.params.id,
      req.auth!.tenantId
    );
    logAudit(req, 'APPOINTMENT_CANCELLED', 'appointment', req.params.id);
    res.json({ ok: true });
  });

  // ---------------- WAITING ROOM ----------------
  app.get('/api/waiting-room', requireAuth, requirePermission('appointments:manage'), (req: Request, res: Response) => {
    const date = String(req.query.date || getCasablancaToday());
    const rows = db
      .prepare(
        `SELECT w.*, p.first_name, p.last_name, p.patient_number, p.phone,
                a.start_time as appointment_time
         FROM waiting_queue w
         JOIN patients p ON p.id = w.patient_id
         LEFT JOIN appointments a ON a.id = w.appointment_id
         WHERE w.tenant_id = ? AND w.queue_date = ?
         ORDER BY
           CASE w.status WHEN 'in_consultation' THEN 0 WHEN 'waiting' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END,
           w.position ASC`
      )
      .all(req.auth!.tenantId, date);
    res.json({ items: rows, date });
  });

  app.post('/api/waiting-room', requireAuth, requirePermission('appointments:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      patientId: z.string().min(4).max(80),
      appointmentId: z.string().max(80).optional().nullable(),
      priority: z.enum(['normal', 'urgent', 'senior']).default('normal'),
      reasonShort: z.string().max(120).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Entrée salle d’attente invalide' });
      return;
    }
    const tenantId = req.auth!.tenantId;
    const today = getCasablancaToday();
    const now = new Date().toISOString();
    const maxPos = (
      db.prepare(`SELECT COALESCE(MAX(position), 0) as m FROM waiting_queue WHERE tenant_id = ? AND queue_date = ?`).get(tenantId, today) as { m: number }
    ).m;
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO waiting_queue (id, tenant_id, clinic_id, appointment_id, patient_id, queue_date, arrived_at, position, priority, status, reason_short, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`
    ).run(id, tenantId, req.auth!.clinicId, parsed.data.appointmentId || null, parsed.data.patientId, today, now, maxPos + 1, parsed.data.priority, parsed.data.reasonShort, now, now);

    logAudit(req, 'WAITING_ROOM_ADDED', 'waiting_queue', id, { patientId: parsed.data.patientId });
    res.status(201).json(db.prepare('SELECT * FROM waiting_queue WHERE id = ?').get(id));
  });

  app.put('/api/waiting-room/:id', requireAuth, requirePermission('appointments:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      status: z.enum(['waiting', 'in_consultation', 'completed', 'cancelled']).optional(),
      priority: z.enum(['normal', 'urgent', 'senior']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Statut invalide' });
      return;
    }
    const tenantId = req.auth!.tenantId;
    const existing = db.prepare('SELECT * FROM waiting_queue WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Entrée introuvable' });
      return;
    }
    const now = new Date().toISOString();
    const nextStatus = parsed.data.status ?? String(existing.status);
    const startedAt = nextStatus === 'in_consultation' ? now : existing.started_at;
    const completedAt = nextStatus === 'completed' ? now : existing.completed_at;
    db.prepare(
      `UPDATE waiting_queue SET status = ?, priority = ?, started_at = ?, completed_at = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(nextStatus, parsed.data.priority ?? existing.priority, startedAt, completedAt, now, req.params.id, tenantId);

    if (existing.appointment_id && (nextStatus === 'in_consultation' || nextStatus === 'completed' || nextStatus === 'cancelled')) {
      db.prepare(`UPDATE appointments SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(
        nextStatus,
        now,
        existing.appointment_id,
        tenantId
      );
    }

    logAudit(req, 'WAITING_ROOM_UPDATED', 'waiting_queue', req.params.id, { status: nextStatus });
    res.json({ ok: true });
  });

  app.post('/api/waiting-room/reorder', requireAuth, requirePermission('appointments:manage'), (req: Request, res: Response) => {
    const schema = z.object({ orderedIds: z.array(z.string().min(4)).min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Liste invalide' });
      return;
    }
    const stmt = db.prepare(`UPDATE waiting_queue SET position = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`);
    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      parsed.data.orderedIds.forEach((id, idx) => stmt.run(idx + 1, now, id, req.auth!.tenantId));
    });
    tx();
    res.json({ ok: true });
  });

  // ---------------- CONSULTATIONS ----------------
  app.get('/api/consultations', requireAuth, requirePermission('clinical:read'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const patientId = String(req.query.patientId || '');
    const search = String(req.query.search || '').trim();
    const where: string[] = ['c.tenant_id = ?'];
    const params: unknown[] = [tenantId];

    if (patientId) {
      where.push('c.patient_id = ?');
      params.push(patientId);
    }
    if (search) {
      where.push('(lower(p.first_name) LIKE ? OR lower(p.last_name) LIKE ? OR lower(c.diagnosis) LIKE ? OR lower(c.reason) LIKE ?)');
      const like = `%${search.toLowerCase()}%`;
      params.push(like, like, like, like);
    }

    const rows = db
      .prepare(
        `SELECT c.*, p.first_name, p.last_name, p.patient_number, p.date_of_birth, p.gender
         FROM consultations c
         JOIN patients p ON p.id = c.patient_id
         WHERE ${where.join(' AND ')}
         ORDER BY c.consulted_at DESC
         LIMIT 100`
      )
      .all(...params);
    res.json({ items: rows });
  });

  app.get('/api/consultations/:id', requireAuth, requirePermission('clinical:read'), (req: Request, res: Response) => {
    const row = db
      .prepare(
        `SELECT c.*, p.first_name, p.last_name, p.patient_number, p.date_of_birth, p.gender
         FROM consultations c
         JOIN patients p ON p.id = c.patient_id
         WHERE c.id = ? AND c.tenant_id = ?`
      )
      .get(req.params.id, req.auth!.tenantId);
    if (!row) {
      res.status(404).json({ error: 'Consultation introuvable' });
      return;
    }
    const amendments = db
      .prepare(
        `SELECT a.*, u.full_name as amended_by_name
         FROM consultation_amendments a
         LEFT JOIN users u ON u.id = a.amended_by
         WHERE a.consultation_id = ? AND a.tenant_id = ?
         ORDER BY a.amended_at DESC`
      )
      .all(req.params.id, req.auth!.tenantId);
    res.json({ consultation: row, amendments });
  });

  app.post('/api/consultations', requireAuth, requirePermission('clinical:write'), (req: Request, res: Response) => {
    const parsed = consultationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Consultation invalide', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    const tenantId = req.auth!.tenantId;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const consultedAt = d.consultedAt || now;

    db.prepare(
      `INSERT INTO consultations (
        id, tenant_id, clinic_id, patient_id, doctor_id, appointment_id, consulted_at,
        reason, symptoms, observations, bp_systolic, bp_diastolic, temperature_c, weight_kg, height_cm, pulse_bpm, spo2_pct,
        diagnosis, treatment_plan, medical_notes, follow_up_date, status, revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?)`
    ).run(
      id,
      tenantId,
      req.auth!.clinicId,
      d.patientId,
      req.auth!.userId,
      d.appointmentId || null,
      consultedAt,
      d.reason,
      d.symptoms,
      d.observations,
      d.bpSystolic ?? null,
      d.bpDiastolic ?? null,
      d.temperatureC ?? null,
      d.weightKg ?? null,
      d.heightCm ?? null,
      d.pulseBpm ?? null,
      d.spo2Pct ?? null,
      d.diagnosis,
      d.treatmentPlan,
      d.medicalNotes,
      d.followUpDate,
      now,
      now
    );

    db.prepare(`UPDATE patients SET last_visit_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(
      consultedAt,
      now,
      d.patientId,
      tenantId
    );
    logAudit(req, 'CONSULTATION_CREATED', 'consultation', id, { patientId: d.patientId });
    res.status(201).json(db.prepare('SELECT * FROM consultations WHERE id = ?').get(id));
  });

  app.put('/api/consultations/:id', requireAuth, requirePermission('clinical:write'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const existing = db.prepare('SELECT * FROM consultations WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Consultation introuvable' });
      return;
    }
    if (existing.status === 'finalized') {
      res.status(409).json({
        error: 'Une consultation finalisée est immuable. Utilisez un avenant traçable pour toute correction.',
        code: 'IMMUTABLE_RECORD',
      });
      return;
    }
    const parsed = consultationSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Données invalides' });
      return;
    }
    const d = parsed.data;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE consultations SET
        reason = ?, symptoms = ?, observations = ?,
        bp_systolic = ?, bp_diastolic = ?, temperature_c = ?, weight_kg = ?, height_cm = ?, pulse_bpm = ?, spo2_pct = ?,
        diagnosis = ?, treatment_plan = ?, medical_notes = ?, follow_up_date = ?,
        revision = revision + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(
      d.reason ?? existing.reason,
      d.symptoms ?? existing.symptoms,
      d.observations ?? existing.observations,
      d.bpSystolic !== undefined ? d.bpSystolic : existing.bp_systolic,
      d.bpDiastolic !== undefined ? d.bpDiastolic : existing.bp_diastolic,
      d.temperatureC !== undefined ? d.temperatureC : existing.temperature_c,
      d.weightKg !== undefined ? d.weightKg : existing.weight_kg,
      d.heightCm !== undefined ? d.heightCm : existing.height_cm,
      d.pulseBpm !== undefined ? d.pulseBpm : existing.pulse_bpm,
      d.spo2Pct !== undefined ? d.spo2Pct : existing.spo2_pct,
      d.diagnosis ?? existing.diagnosis,
      d.treatmentPlan ?? existing.treatment_plan,
      d.medicalNotes ?? existing.medical_notes,
      d.followUpDate ?? existing.follow_up_date,
      now,
      req.params.id,
      tenantId
    );
    logAudit(req, 'CONSULTATION_UPDATED', 'consultation', req.params.id);
    res.json(db.prepare('SELECT * FROM consultations WHERE id = ?').get(req.params.id));
  });

  app.post('/api/consultations/:id/finalize', requireAuth, requireDoctorOnly, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const existing = db.prepare('SELECT * FROM consultations WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Consultation introuvable' });
      return;
    }
    if (existing.status === 'finalized') {
      res.status(409).json({ error: 'Déjà finalisée' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE consultations SET status = 'finalized', finalized_at = ?, finalized_by = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(now, req.auth!.userId, now, req.params.id, tenantId);
    if (existing.diagnosis) {
      db.prepare(
        `INSERT INTO diagnoses (id, tenant_id, consultation_id, label, is_primary, created_at)
         VALUES (?, ?, ?, ?, 1, ?)`
      ).run(crypto.randomUUID(), tenantId, req.params.id, String(existing.diagnosis), now);
    }
    logAudit(req, 'CONSULTATION_FINALIZED', 'consultation', req.params.id);
    res.json(db.prepare('SELECT * FROM consultations WHERE id = ?').get(req.params.id));
  });

  app.post('/api/consultations/:id/amendments', requireAuth, requireDoctorOnly, (req: Request, res: Response) => {
    const schema = z.object({
      reason: z.string().min(5).max(500),
      diagnosis: z.string().max(2000).optional(),
      treatmentPlan: z.string().max(3000).optional(),
      medicalNotes: z.string().max(4000).optional(),
      observations: z.string().max(3000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Un motif détaillé est obligatoire pour tout avenant médical.' });
      return;
    }
    const tenantId = req.auth!.tenantId;
    const existing = db.prepare('SELECT * FROM consultations WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Consultation introuvable' });
      return;
    }

    const now = new Date().toISOString();
    const updatedFields = {
      diagnosis: parsed.data.diagnosis ?? String(existing.diagnosis || ''),
      treatment_plan: parsed.data.treatmentPlan ?? String(existing.treatment_plan || ''),
      medical_notes: parsed.data.medicalNotes ?? String(existing.medical_notes || ''),
      observations: parsed.data.observations ?? String(existing.observations || ''),
    };
    const prevSnapshot = {
      diagnosis: existing.diagnosis,
      treatment_plan: existing.treatment_plan,
      medical_notes: existing.medical_notes,
      observations: existing.observations,
      revision: existing.revision,
    };

    const amendmentId = crypto.randomUUID();
    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO consultation_amendments (id, tenant_id, consultation_id, previous_snapshot_json, new_snapshot_json, reason, amended_by, amended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        amendmentId,
        tenantId,
        req.params.id,
        JSON.stringify(prevSnapshot),
        JSON.stringify({ ...updatedFields, revision: Number(existing.revision || 1) + 1 }),
        parsed.data.reason,
        req.auth!.userId,
        now
      );
      db.prepare(
        `UPDATE consultations SET diagnosis = ?, treatment_plan = ?, medical_notes = ?, observations = ?, revision = revision + 1, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      ).run(updatedFields.diagnosis, updatedFields.treatment_plan, updatedFields.medical_notes, updatedFields.observations, now, req.params.id, tenantId);
    });
    tx();
    logAudit(req, 'CONSULTATION_AMENDED', 'consultation', req.params.id, { amendmentId, reason: parsed.data.reason });
    res.status(201).json({ amendmentId, consultation: db.prepare('SELECT * FROM consultations WHERE id = ?').get(req.params.id) });
  });

  // ---------------- MEDICATIONS ----------------
  app.get('/api/medications', requireAuth, (req: Request, res: Response) => {
    const search = String(req.query.search || '').trim();
    const showArchived = req.query.archived === '1';
    const where = ['tenant_id = ?'];
    const params: unknown[] = [req.auth!.tenantId];
    if (!showArchived) where.push('archived = 0');
    if (search) {
      where.push('(lower(name) LIKE ? OR lower(brand) LIKE ? OR lower(generic_name) LIKE ? OR lower(active_ingredient) LIKE ?)');
      const like = `%${search.toLowerCase()}%`;
      params.push(like, like, like, like);
    }
    const items = db.prepare(`SELECT * FROM medications WHERE ${where.join(' AND ')} ORDER BY name ASC LIMIT 300`).all(...params);
    res.json({ items });
  });

  app.post('/api/medications', requireAuth, requirePermission('prescriptions:write'), (req: Request, res: Response) => {
    const schema = z.object({
      name: z.string().min(1).max(200),
      brand: z.string().max(120).optional().default(''),
      genericName: z.string().max(160).optional().default(''),
      activeIngredient: z.string().max(160).optional().default(''),
      form: z.string().max(80).optional().default(''),
      strength: z.string().max(80).optional().default(''),
      packaging: z.string().max(80).optional().default(''),
      notes: z.string().max(500).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Médicament invalide' });
      return;
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const d = parsed.data;
    db.prepare(
      `INSERT INTO medications (id, tenant_id, name, brand, generic_name, active_ingredient, form, strength, packaging, notes, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(id, req.auth!.tenantId, d.name, d.brand, d.genericName, d.activeIngredient, d.form, d.strength, d.packaging, d.notes, now, now);
    logAudit(req, 'MEDICATION_CREATED', 'medication', id);
    res.status(201).json(db.prepare('SELECT * FROM medications WHERE id = ?').get(id));
  });

  app.put('/api/medications/:id', requireAuth, requirePermission('prescriptions:write'), (req: Request, res: Response) => {
    const schema = z.object({
      name: z.string().min(1).max(200).optional(),
      brand: z.string().max(120).optional(),
      genericName: z.string().max(160).optional(),
      activeIngredient: z.string().max(160).optional(),
      form: z.string().max(80).optional(),
      strength: z.string().max(80).optional(),
      packaging: z.string().max(80).optional(),
      notes: z.string().max(500).optional(),
      archived: z.boolean().optional(),
    });
    const existing = db.prepare('SELECT * FROM medications WHERE id = ? AND tenant_id = ?').get(req.params.id, req.auth!.tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Médicament introuvable' });
      return;
    }
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Données invalides' });
      return;
    }
    const d = parsed.data;
    db.prepare(
      `UPDATE medications SET name = ?, brand = ?, generic_name = ?, active_ingredient = ?, form = ?, strength = ?, packaging = ?, notes = ?, archived = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(
      d.name ?? existing.name,
      d.brand ?? existing.brand,
      d.genericName ?? existing.generic_name,
      d.activeIngredient ?? existing.active_ingredient,
      d.form ?? existing.form,
      d.strength ?? existing.strength,
      d.packaging ?? existing.packaging,
      d.notes ?? existing.notes,
      d.archived === undefined ? existing.archived : d.archived ? 1 : 0,
      new Date().toISOString(),
      req.params.id,
      req.auth!.tenantId
    );
    res.json(db.prepare('SELECT * FROM medications WHERE id = ?').get(req.params.id));
  });

  app.post('/api/medications/import', requireAuth, requirePermission('prescriptions:write'), (req: Request, res: Response) => {
    const schema = z.object({
      rows: z
        .array(
          z.object({
            name: z.string().min(1).max(200),
            brand: z.string().max(120).optional().default(''),
            genericName: z.string().max(160).optional().default(''),
            activeIngredient: z.string().max(160).optional().default(''),
            form: z.string().max(80).optional().default(''),
            strength: z.string().max(80).optional().default(''),
            packaging: z.string().max(80).optional().default(''),
          })
        )
        .min(1)
        .max(1000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Fichier CSV invalide' });
      return;
    }
    const now = new Date().toISOString();
    const stmt = db.prepare(
      `INSERT INTO medications (id, tenant_id, name, brand, generic_name, active_ingredient, form, strength, packaging, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    );
    const tx = db.transaction(() => {
      for (const r of parsed.data.rows) {
        stmt.run(crypto.randomUUID(), req.auth!.tenantId, r.name, r.brand, r.genericName, r.activeIngredient, r.form, r.strength, r.packaging, now, now);
      }
    });
    tx();
    logAudit(req, 'MEDICATIONS_IMPORTED', 'medication', 'batch', { count: parsed.data.rows.length });
    res.status(201).json({ imported: parsed.data.rows.length });
  });

  app.get('/api/medications/export', requireAuth, requirePermission('prescriptions:read'), (req: Request, res: Response) => {
    const rows = db.prepare('SELECT name, brand, generic_name, active_ingredient, form, strength, packaging FROM medications WHERE tenant_id = ? AND archived = 0 ORDER BY name ASC').all(req.auth!.tenantId) as Array<Record<string, unknown>>;
    const header = ['Nom', 'Marque', 'DCI', 'Principe actif', 'Forme', 'Dosage', 'Conditionnement'].map(sanitizeCsvCell).join(',');
    const lines = rows.map((r) => [r.name, r.brand, r.generic_name, r.active_ingredient, r.form, r.strength, r.packaging].map(sanitizeCsvCell).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="catalogue_medicaments_eyame_reda.csv"');
    res.send([header, ...lines].join('\n'));
  });

  // ---------------- PRESCRIPTIONS ----------------
  app.get('/api/prescriptions', requireAuth, requirePermission('prescriptions:read'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const rows = db
      .prepare(
        `SELECT pr.*, p.first_name, p.last_name, p.patient_number, p.date_of_birth, p.gender
         FROM prescriptions pr
         JOIN patients p ON p.id = pr.patient_id
         WHERE pr.tenant_id = ?
         ORDER BY pr.created_at DESC
         LIMIT 100`
      )
      .all(tenantId) as Array<Record<string, unknown>>;

    const enriched = rows.map((r) => ({
      ...r,
      items: db
        .prepare(`SELECT * FROM prescription_items WHERE prescription_id = ? AND tenant_id = ? ORDER BY sort_order ASC`)
        .all(String(r.id), tenantId),
    }));
    res.json({ items: enriched });
  });

  app.get('/api/prescriptions/:id', requireAuth, requirePermission('prescriptions:read'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const rx = db
      .prepare(
        `SELECT pr.*, p.first_name, p.last_name, p.patient_number, p.date_of_birth, p.gender
         FROM prescriptions pr
         JOIN patients p ON p.id = pr.patient_id
         WHERE pr.id = ? AND pr.tenant_id = ?`
      )
      .get(req.params.id, tenantId);
    if (!rx) {
      res.status(404).json({ error: 'Ordonnance introuvable' });
      return;
    }
    const items = db
      .prepare(`SELECT * FROM prescription_items WHERE prescription_id = ? AND tenant_id = ? ORDER BY sort_order ASC`)
      .all(req.params.id, tenantId);
    res.json({ prescription: rx, items });
  });

  app.post('/api/prescriptions', requireAuth, requirePermission('prescriptions:write'), (req: Request, res: Response) => {
    const parsed = prescriptionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ordonnance invalide', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    const tenantId = req.auth!.tenantId;
    const id = crypto.randomUUID();
    const rxNumber = nextSequence('prescriptions', 'ORD', tenantId);
    const now = new Date().toISOString();

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO prescriptions (id, tenant_id, clinic_id, patient_id, consultation_id, doctor_id, prescription_number, language, doctor_notes, status, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?)`
      ).run(id, tenantId, req.auth!.clinicId, d.patientId, d.consultationId || null, req.auth!.userId, rxNumber, d.language, d.doctorNotes, now, now);

      const stmt = db.prepare(
        `INSERT INTO prescription_items (id, tenant_id, prescription_id, medication_id, medication_name, dosage, frequency, duration, quantity, instructions, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      d.items.forEach((item, idx) => {
        stmt.run(
          crypto.randomUUID(),
          tenantId,
          id,
          item.medicationId || null,
          item.medicationName,
          item.dosage,
          item.frequency,
          item.duration,
          item.quantity,
          item.instructions,
          idx
        );
      });
    });
    tx();
    logAudit(req, 'PRESCRIPTION_CREATED', 'prescription', id, { prescriptionNumber: rxNumber });
    res.status(201).json({
      id,
      prescription_number: rxNumber,
      status: 'draft',
      items: db.prepare(`SELECT * FROM prescription_items WHERE prescription_id = ? ORDER BY sort_order ASC`).all(id),
    });
  });

  app.post('/api/prescriptions/:id/approve', requireAuth, requireDoctorOnly, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const existing = db.prepare('SELECT * FROM prescriptions WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Ordonnance introuvable' });
      return;
    }
    if (existing.status === 'signed' || existing.status === 'approved') {
      res.status(409).json({ error: 'Ordonnance déjà approuvée et signée' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE prescriptions SET status = 'signed', approved_at = ?, approved_by = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(now, req.auth!.userId, now, req.params.id, tenantId);
    logAudit(req, 'PRESCRIPTION_SIGNED', 'prescription', req.params.id);
    res.json({ ok: true, status: 'signed', approved_at: now });
  });

  // ---------------- EXAMINATIONS (LAB & RADIOLOGY) ----------------
  app.get('/api/examinations', requireAuth, requirePermission('exams:read'), (req: Request, res: Response) => {
    const type = String(req.query.type || '');
    const where = ['e.tenant_id = ?'];
    const params: unknown[] = [req.auth!.tenantId];
    if (type === 'laboratory' || type === 'radiology') {
      where.push('e.exam_type = ?');
      params.push(type);
    }
    const rows = db
      .prepare(
        `SELECT e.*, p.first_name, p.last_name, p.patient_number
         FROM examination_orders e
         JOIN patients p ON p.id = e.patient_id
         WHERE ${where.join(' AND ')}
         ORDER BY e.requested_date DESC, e.created_at DESC`
      )
      .all(...params) as Array<Record<string, unknown>>;
    const enriched = rows.map((r) => ({
      ...r,
      results: db.prepare(`SELECT * FROM examination_results WHERE order_id = ? ORDER BY recorded_at DESC`).all(String(r.id)),
    }));
    res.json({ items: enriched });
  });

  app.post('/api/examinations', requireAuth, requirePermission('exams:write'), (req: Request, res: Response) => {
    const schema = z.object({
      patientId: z.string().min(4).max(80),
      consultationId: z.string().max(80).optional().nullable(),
      examType: z.enum(['laboratory', 'radiology']),
      title: z.string().min(2).max(240),
      bodyArea: z.string().max(120).optional().default(''),
      facilityName: z.string().max(160).optional().default(''),
      requestedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      clinicalNotes: z.string().max(1000).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Demande d’examen invalide' });
      return;
    }
    const d = parsed.data;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO examination_orders (
        id, tenant_id, patient_id, consultation_id, doctor_id, exam_type, title, body_area,
        facility_name, requested_date, status, clinical_notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?)`
    ).run(id, req.auth!.tenantId, d.patientId, d.consultationId || null, req.auth!.userId, d.examType, d.title, d.bodyArea, d.facilityName, d.requestedDate || getCasablancaToday(), d.clinicalNotes, now, now);
    logAudit(req, 'EXAM_ORDERED', 'examination_order', id, { examType: d.examType });
    res.status(201).json(db.prepare('SELECT * FROM examination_orders WHERE id = ?').get(id));
  });

  app.put('/api/examinations/:id', requireAuth, requirePermission('exams:write'), (req: Request, res: Response) => {
    const schema = z.object({
      status: z.enum(['requested', 'scheduled', 'completed', 'results_received', 'reviewed']).optional(),
      facilityName: z.string().max(160).optional(),
      doctorComments: z.string().max(2000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Mise à jour invalide' });
      return;
    }
    const tenantId = req.auth!.tenantId;
    const existing = db.prepare('SELECT * FROM examination_orders WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Examen introuvable' });
      return;
    }
    if (parsed.data.status === 'reviewed' && req.auth!.roleCode !== 'DOCTOR') {
      res.status(403).json({ error: 'Seul le médecin peut valider une interprétation clinique.' });
      return;
    }
    const now = new Date().toISOString();
    const nextStatus = parsed.data.status ?? String(existing.status);
    db.prepare(
      `UPDATE examination_orders SET status = ?, facility_name = ?, doctor_comments = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(
      nextStatus,
      parsed.data.facilityName ?? existing.facility_name,
      parsed.data.doctorComments ?? existing.doctor_comments,
      nextStatus === 'reviewed' ? req.auth!.userId : existing.reviewed_by,
      nextStatus === 'reviewed' ? now : existing.reviewed_at,
      now,
      req.params.id,
      tenantId
    );
    res.json(db.prepare('SELECT * FROM examination_orders WHERE id = ?').get(req.params.id));
  });

  app.post('/api/examinations/:id/results', requireAuth, requirePermission('exams:write'), (req: Request, res: Response) => {
    const schema = z.object({
      summary: z.string().min(1).max(4000),
      doctorComments: z.string().max(2000).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Résultat invalide' });
      return;
    }
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO examination_results (id, tenant_id, order_id, summary, recorded_at) VALUES (?, ?, ?, ?, ?)`
    ).run(id, req.auth!.tenantId, req.params.id, parsed.data.summary, now);
    db.prepare(
      `UPDATE examination_orders SET status = 'results_received', doctor_comments = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
    ).run(parsed.data.doctorComments, now, req.params.id, req.auth!.tenantId);
    logAudit(req, 'EXAM_RESULT_RECORDED', 'examination_order', req.params.id);
    res.status(201).json({ id, ok: true });
  });
}
