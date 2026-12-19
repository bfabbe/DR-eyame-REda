import {
  checkRateLimit,
  getCasablancaMonthPrefix,
  getCasablancaToday,
  hashPasswordWorker,
  isValidId,
  resetRateLimit,
  sanitizeCsvCell,
  sha256Hex,
  verifyPasswordWorker,
} from './crypto.ts';
import {
  createWorkerSession,
  DEFAULT_CLINIC_ID,
  DEFAULT_TENANT_ID,
  extractBearer,
  getPermissionsForRole,
  logWorkerAudit,
  nextWorkerSequence,
  requireWorkerAuth,
  requireWorkerDoctor,
  requireWorkerPerm,
} from './db.ts';
import { csvResponse, jsonResponse, matchRoute, readJsonBody, type WorkerRequestContext } from './types.ts';

export async function handleClinicalRoutes(ctx: WorkerRequestContext): Promise<Response | null> {
  const { method, path, env, url, request } = ctx;
  const db = env.DB;

  // ---------------- AUTH ----------------
  if (path === '/api/auth/setup-status' && method === 'GET') {
    const count = await db.prepare(`SELECT COUNT(*) as cnt FROM users WHERE tenant_id = ?`).bind(DEFAULT_TENANT_ID).first<{ cnt: number }>();
    const clinic = await db.prepare(`SELECT name, specialty, city, default_language FROM clinics WHERE id = ?`).bind(DEFAULT_CLINIC_ID).first();
    return jsonResponse({
      needsSetup: (count?.cnt || 0) === 0,
      clinic: clinic || { name: 'Cabinet Dr. Eyame Reda', specialty: 'Médecine générale' },
    });
  }

  if (path === '/api/auth/setup' && method === 'POST') {
    const existing = await db.prepare(`SELECT COUNT(*) as cnt FROM users WHERE tenant_id = ?`).bind(DEFAULT_TENANT_ID).first<{ cnt: number }>();
    if ((existing?.cnt || 0) > 0) {
      return jsonResponse({ error: 'Le compte administrateur est déjà configuré.' }, 409);
    }
    const body = await readJsonBody<{ fullName?: string; username?: string; email?: string; password?: string; language?: string }>(request);
    const fullName = String(body?.fullName || 'Dr. Eyame Reda').trim();
    const username = String(body?.username || '').trim().toLowerCase();
    const email = String(body?.email || '').trim().toLowerCase();
    const password = String(body?.password || '');
    const language = (body?.language === 'ar' || body?.language === 'en' ? body.language : 'fr') as 'fr' | 'ar' | 'en';

    if (!/^[a-zA-Z0-9._-]{3,60}$/.test(username) || !email.includes('@') || password.length < 8) {
      return jsonResponse({ error: 'Informations invalides (mot de passe min. 8 caractères).' }, 400);
    }
    const { hash, salt } = await hashPasswordWorker(password);
    const userId = crypto.randomUUID();
    const now = new Date().toISOString();

    await db.batch([
      db
        .prepare(
          `INSERT INTO users (id, tenant_id, clinic_id, username, email, full_name, title, password_hash, password_salt, language, theme, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'Médecin généraliste', ?, ?, ?, 'light', 'active', ?, ?)`
        )
        .bind(userId, DEFAULT_TENANT_ID, DEFAULT_CLINIC_ID, username, email, fullName, hash, salt, language, now, now),
      db.prepare(`INSERT INTO user_roles (user_id, role_code, assigned_at) VALUES (?, 'DOCTOR', ?)`).bind(userId, now),
    ]);

    const session = await createWorkerSession(db, userId, DEFAULT_TENANT_ID, request.headers.get('User-Agent') || 'Web', ctx.ip, false);
    const permissions = await getPermissionsForRole(db, DEFAULT_TENANT_ID, 'DOCTOR');
    await logWorkerAudit(ctx, 'INITIAL_SETUP', 'user', userId, { username }, { tenantId: DEFAULT_TENANT_ID, userId, userName: fullName, roleCode: 'DOCTOR' });

    return jsonResponse(
      {
        token: session.token,
        expiresAt: session.expiresAt,
        user: { id: userId, username, email, fullName, title: 'Médecin généraliste', roleCode: 'DOCTOR', permissions, language, theme: 'light' },
      },
      201
    );
  }

  if (path === '/api/auth/login' && method === 'POST') {
    const body = await readJsonBody<{ identifier?: string; password?: string; remember?: boolean; deviceLabel?: string }>(request);
    const identifier = String(body?.identifier || '').trim().toLowerCase();
    const password = String(body?.password || '');
    if (!identifier || !password) return jsonResponse({ error: 'Identifiant et mot de passe requis' }, 400);

    const rateKey = `${ctx.ip}:${identifier}`;
    if (!checkRateLimit(rateKey, 12, 15 * 60 * 1000)) {
      return jsonResponse({ error: 'Trop de tentatives. Veuillez réessayer dans quelques minutes.' }, 429);
    }

    const user = await db
      .prepare(
        `SELECT u.*, ur.role_code FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         WHERE u.tenant_id = ? AND (lower(u.username) = ? OR lower(u.email) = ?)`
      )
      .bind(DEFAULT_TENANT_ID, identifier, identifier)
      .first<{
        id: string;
        tenant_id: string;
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
      }>();

    if (!user || user.status !== 'active') return jsonResponse({ error: 'Identifiants incorrects' }, 401);
    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      return jsonResponse({ error: 'Compte temporairement verrouillé.' }, 423);
    }

    const valid = await verifyPasswordWorker(password, user.password_hash, user.password_salt);
    if (!valid) {
      const next = (user.failed_attempts || 0) + 1;
      const lockedUntil = next >= 8 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      await db.prepare(`UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?`).bind(next, lockedUntil, new Date().toISOString(), user.id).run();
      await logWorkerAudit(ctx, 'LOGIN_FAILED', 'user', user.id, { identifier }, { tenantId: user.tenant_id, userName: identifier });
      return jsonResponse({ error: 'Identifiants incorrects' }, 401);
    }

    resetRateLimit(rateKey);
    const now = new Date().toISOString();
    await db.prepare(`UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE id = ?`).bind(now, now, user.id).run();

    const session = await createWorkerSession(db, user.id, user.tenant_id, body?.deviceLabel || request.headers.get('User-Agent') || 'Web', ctx.ip, Boolean(body?.remember));
    const permissions = await getPermissionsForRole(db, user.tenant_id, user.role_code);
    await logWorkerAudit(ctx, 'LOGIN_SUCCESS', 'user', user.id, { role: user.role_code }, { tenantId: user.tenant_id, userId: user.id, userName: user.full_name, roleCode: user.role_code });

    return jsonResponse({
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
  }

  if (path === '/api/auth/forgot-password' && method === 'POST') {
    return jsonResponse({
      message: 'Pour des raisons de sécurité médicale, la réinitialisation du mot de passe doit être effectuée par le médecin titulaire ou l’administrateur système.',
    });
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    const token = extractBearer(request);
    if (token) {
      await db.prepare(`UPDATE sessions SET revoked_at = ? WHERE token_hash = ?`).bind(new Date().toISOString(), await sha256Hex(token)).run();
    }
    await logWorkerAudit(ctx, 'LOGOUT', 'session', ctx.auth!.sessionId);
    return jsonResponse({ ok: true });
  }

  if (path === '/api/auth/refresh' && method === 'POST') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    const newExpiry = new Date(Date.now() + 1000 * 60 * 60 * 12).toISOString();
    await db.prepare(`UPDATE sessions SET expires_at = ? WHERE id = ?`).bind(newExpiry, ctx.auth!.sessionId).run();
    return jsonResponse({ ok: true, expiresAt: newExpiry });
  }

  if (path === '/api/auth/me' && method === 'GET') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    return jsonResponse({
      user: {
        id: ctx.auth!.userId,
        username: ctx.auth!.username,
        email: ctx.auth!.email,
        fullName: ctx.auth!.fullName,
        title: ctx.auth!.title,
        roleCode: ctx.auth!.roleCode,
        permissions: ctx.auth!.permissions,
        language: ctx.auth!.language,
        theme: ctx.auth!.theme,
      },
    });
  }

  if (path === '/api/auth/preferences' && method === 'PATCH') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    const body = await readJsonBody<{ language?: string; theme?: string }>(request);
    const now = new Date().toISOString();
    if (body?.language === 'fr' || body?.language === 'ar' || body?.language === 'en') {
      await db.prepare(`UPDATE users SET language = ?, updated_at = ? WHERE id = ?`).bind(body.language, now, ctx.auth!.userId).run();
    }
    if (body?.theme === 'light' || body?.theme === 'dark') {
      await db.prepare(`UPDATE users SET theme = ?, updated_at = ? WHERE id = ?`).bind(body.theme, now, ctx.auth!.userId).run();
    }
    return jsonResponse({ ok: true });
  }

  // ---------------- DASHBOARD ----------------
  if (path === '/api/dashboard' && method === 'GET') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    const tenantId = ctx.auth!.tenantId;
    const today = getCasablancaToday();
    const monthPrefix = getCasablancaMonthPrefix();
    const perms = new Set(ctx.auth!.permissions);

    const totalPatients = perms.has('patients:read')
      ? (await db.prepare(`SELECT COUNT(*) as cnt FROM patients WHERE tenant_id = ? AND status = 'active'`).bind(tenantId).first<{ cnt: number }>())?.cnt || 0
      : 0;
    const newPatientsMonth = perms.has('patients:read')
      ? (await db.prepare(`SELECT COUNT(*) as cnt FROM patients WHERE tenant_id = ? AND status = 'active' AND substr(created_at,1,7) = ?`).bind(tenantId, monthPrefix).first<{ cnt: number }>())?.cnt || 0
      : 0;
    const todayAppointments = perms.has('appointments:manage')
      ? (await db.prepare(`SELECT COUNT(*) as cnt FROM appointments WHERE tenant_id = ? AND appointment_date = ? AND status != 'cancelled'`).bind(tenantId, today).first<{ cnt: number }>())?.cnt || 0
      : 0;
    const waitingPatients = perms.has('appointments:manage')
      ? (await db.prepare(`SELECT COUNT(*) as cnt FROM waiting_queue WHERE tenant_id = ? AND queue_date = ? AND status = 'waiting'`).bind(tenantId, today).first<{ cnt: number }>())?.cnt || 0
      : 0;
    const completedConsultations = perms.has('clinical:read')
      ? (await db.prepare(`SELECT COUNT(*) as cnt FROM consultations WHERE tenant_id = ? AND status = 'finalized' AND substr(consulted_at,1,10) = ?`).bind(tenantId, today).first<{ cnt: number }>())?.cnt || 0
      : 0;
    const unpaid = perms.has('invoices:manage')
      ? (await db.prepare(`SELECT COUNT(*) as cnt, COALESCE(SUM(balance_centimes),0) as total FROM invoices WHERE tenant_id = ? AND status IN ('unpaid','partial')`).bind(tenantId).first<{ cnt: number; total: number }>()) || { cnt: 0, total: 0 }
      : { cnt: 0, total: 0 };
    const dailyRevenue = perms.has('invoices:manage') || perms.has('finance:reports')
      ? (await db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as total FROM payments WHERE tenant_id = ? AND substr(paid_at,1,10) = ?`).bind(tenantId, today).first<{ total: number }>())?.total || 0
      : 0;
    const monthlyRevenue = perms.has('finance:reports')
      ? (await db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as total FROM payments WHERE tenant_id = ? AND substr(paid_at,1,7) = ?`).bind(tenantId, monthPrefix).first<{ total: number }>())?.total || 0
      : 0;

    const todaySchedule = perms.has('appointments:manage')
      ? (await db.prepare(`SELECT a.id, a.start_time, a.duration_min, a.reason, a.status, a.priority, p.id as patient_id, p.first_name, p.last_name, p.patient_number FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.tenant_id = ? AND a.appointment_date = ? ORDER BY a.start_time ASC LIMIT 12`).bind(tenantId, today).all()).results
      : [];
    const waitingList = perms.has('appointments:manage')
      ? (await db.prepare(`SELECT w.id, w.arrived_at, w.position, w.priority, w.status, w.reason_short, p.id as patient_id, p.first_name, p.last_name, p.patient_number FROM waiting_queue w JOIN patients p ON p.id = w.patient_id WHERE w.tenant_id = ? AND w.queue_date = ? AND w.status IN ('waiting','in_consultation') ORDER BY w.position ASC LIMIT 12`).bind(tenantId, today).all()).results
      : [];
    const recentPatients = perms.has('patients:read')
      ? (await db.prepare(`SELECT id, patient_number, first_name, last_name, phone, gender, date_of_birth, created_at, last_visit_at FROM patients WHERE tenant_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 6`).bind(tenantId).all()).results
      : [];
    const recentConsultations = perms.has('clinical:read')
      ? (await db.prepare(`SELECT c.id, c.consulted_at, c.reason, c.diagnosis, c.status, p.id as patient_id, p.first_name, p.last_name, p.patient_number FROM consultations c JOIN patients p ON p.id = c.patient_id WHERE c.tenant_id = ? ORDER BY c.consulted_at DESC LIMIT 6`).bind(tenantId).all()).results
      : [];
    const recentActivities = perms.has('audit:read')
      ? (await db.prepare(`SELECT id, user_name, action, entity_type, created_at FROM audit_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 8`).bind(tenantId).all()).results
      : [];
    const notifications = (await db.prepare(`SELECT id, category, title, message, created_at FROM notifications WHERE tenant_id = ? AND is_read = 0 ORDER BY created_at DESC LIMIT 6`).bind(tenantId).all()).results;

    const chartDays = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dayStr = d.toISOString().slice(0, 10);
      const rev = perms.has('finance:reports')
        ? (await db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as total FROM payments WHERE tenant_id = ? AND substr(paid_at,1,10) = ?`).bind(tenantId, dayStr).first<{ total: number }>())?.total || 0
        : 0;
      const appts = perms.has('appointments:manage')
        ? (await db.prepare(`SELECT COUNT(*) as cnt FROM appointments WHERE tenant_id = ? AND appointment_date = ? AND status != 'cancelled'`).bind(tenantId, dayStr).first<{ cnt: number }>())?.cnt || 0
        : 0;
      const cons = perms.has('clinical:read')
        ? (await db.prepare(`SELECT COUNT(*) as cnt FROM consultations WHERE tenant_id = ? AND substr(consulted_at,1,10) = ?`).bind(tenantId, dayStr).first<{ cnt: number }>())?.cnt || 0
        : 0;
      chartDays.push({ date: dayStr.slice(5), revenueMad: Math.round(rev) / 100, appointments: appts, consultations: cons });
    }

    return jsonResponse({
      today,
      kpis: {
        totalPatients,
        newPatientsMonth,
        todayAppointments,
        waitingPatients,
        completedConsultations,
        unpaidInvoicesCount: unpaid.cnt,
        unpaidInvoicesCentimes: unpaid.total,
        dailyRevenueCentimes: dailyRevenue,
        monthlyRevenueCentimes: monthlyRevenue,
      },
      todaySchedule,
      waitingList,
      recentPatients,
      recentConsultations,
      recentActivities,
      notifications,
      chartDays,
    });
  }

  // ---------------- PATIENTS ----------------
  if (path === '/api/patients/duplicates' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'patients:read');
    if (err) return err;
    const fn = (url.searchParams.get('firstName') || '').trim().toLowerCase();
    const ln = (url.searchParams.get('lastName') || '').trim().toLowerCase();
    const dob = (url.searchParams.get('dateOfBirth') || '').trim();
    const phone = (url.searchParams.get('phone') || '').trim();
    if (!ln && !phone) return jsonResponse({ matches: [] });
    const { results } = await db
      .prepare(
        `SELECT id, patient_number, first_name, last_name, date_of_birth, phone FROM patients
         WHERE tenant_id = ? AND status = 'active'
           AND ((lower(first_name) = ? AND lower(last_name) = ?) OR (lower(last_name) = ? AND date_of_birth = ? AND ? != '') OR (phone = ? AND ? != ''))
         LIMIT 5`
      )
      .bind(ctx.auth!.tenantId, fn, ln, ln, dob, dob, phone, phone)
      .all();
    return jsonResponse({ matches: results });
  }

  if (path === '/api/patients' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'patients:read');
    if (err) return err;
    const tenantId = ctx.auth!.tenantId;
    const search = (url.searchParams.get('search') || '').trim();
    const insurance = url.searchParams.get('insurance') || '';
    const page = Math.max(1, Number(url.searchParams.get('page') || 1));
    const pageSize = Math.min(100, Math.max(5, Number(url.searchParams.get('pageSize') || 25)));
    const offset = (page - 1) * pageSize;

    const where = ['tenant_id = ?', "status = 'active'"];
    const params: unknown[] = [tenantId];
    if (insurance && insurance !== 'ALL') {
      where.push('insurance_type = ?');
      params.push(insurance);
    }
    if (search) {
      const like = `%${search.toLowerCase()}%`;
      where.push('(lower(first_name) LIKE ? OR lower(last_name) LIKE ? OR lower(patient_number) LIKE ? OR phone LIKE ? OR lower(cin) LIKE ?)');
      params.push(like, like, like, `%${search}%`, like);
    }
    const whereSql = where.join(' AND ');
    const total = (await db.prepare(`SELECT COUNT(*) as cnt FROM patients WHERE ${whereSql}`).bind(...params).first<{ cnt: number }>())?.cnt || 0;
    const { results } = await db
      .prepare(`SELECT id, patient_number, first_name, last_name, date_of_birth, gender, phone, email, city, insurance_type, insurance_number, blood_group, status, last_visit_at, created_at, updated_at, revision FROM patients WHERE ${whereSql} ORDER BY last_name ASC, first_name ASC LIMIT ? OFFSET ?`)
      .bind(...params, pageSize, offset)
      .all<Record<string, unknown>>();

    const canClinical = ctx.auth!.permissions.includes('clinical:read');
    const items = await Promise.all(
      results.map(async (row) => {
        if (!canClinical) return { ...row, allergyCount: 0, allergies: [] };
        const allergies = (await db.prepare(`SELECT id, substance, severity FROM patient_allergies WHERE tenant_id = ? AND patient_id = ?`).bind(tenantId, String(row.id)).all()).results;
        return { ...row, allergyCount: allergies.length, allergies };
      })
    );
    return jsonResponse({ items, total, page, pageSize });
  }

  if (path === '/api/patients' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'patients:write');
    if (err) return err;
    const d = await readJsonBody<Record<string, unknown>>(request);
    if (!d?.firstName || !d?.lastName || !d?.dateOfBirth || (d.gender !== 'M' && d.gender !== 'F')) {
      return jsonResponse({ error: 'Données patient invalides' }, 400);
    }
    const tenantId = ctx.auth!.tenantId;
    const id = typeof d.clientId === 'string' && isValidId(d.clientId) ? d.clientId : crypto.randomUUID();
    const patientNumber = await nextWorkerSequence(db, 'patients', 'PAT', tenantId);
    const now = new Date().toISOString();
    const canWriteClinical = ctx.auth!.permissions.includes('clinical:write');

    const stmts = [
      db
        .prepare(
          `INSERT INTO patients (id, tenant_id, clinic_id, patient_number, first_name, last_name, date_of_birth, gender, phone, email, address, city, cin, insurance_type, insurance_number, blood_group, status, notes_admin, notes_clinical, current_medications, revision, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, 1, ?, ?, ?)`
        )
        .bind(
          id,
          tenantId,
          ctx.auth!.clinicId,
          patientNumber,
          String(d.firstName).trim(),
          String(d.lastName).trim(),
          String(d.dateOfBirth),
          d.gender,
          String(d.phone || '').trim(),
          String(d.email || '').trim(),
          String(d.address || '').trim(),
          String(d.city || '').trim(),
          String(d.cin || '').trim(),
          String(d.insuranceType || 'NONE'),
          String(d.insuranceNumber || '').trim(),
          String(d.bloodGroup || '').trim(),
          String(d.notesAdmin || '').trim(),
          canWriteClinical ? String(d.notesClinical || '').trim() : '',
          canWriteClinical ? String(d.currentMedications || '').trim() : '',
          ctx.auth!.userId,
          now,
          now
        ),
    ];

    if (String(d.emergencyPhone || '').trim() && String(d.emergencyName || '').trim()) {
      stmts.push(
        db
          .prepare(`INSERT INTO patient_contacts (id, tenant_id, patient_id, name, relationship, phone, is_emergency, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`)
          .bind(crypto.randomUUID(), tenantId, id, String(d.emergencyName).trim(), String(d.emergencyRelationship || '').trim(), String(d.emergencyPhone).trim(), now)
      );
    }
    if (canWriteClinical && String(d.allergiesText || '').trim()) {
      for (const s of String(d.allergiesText).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)) {
        stmts.push(
          db
            .prepare(`INSERT INTO patient_allergies (id, tenant_id, patient_id, substance, severity, recorded_by, created_at) VALUES (?, ?, ?, ?, 'moderate', ?, ?)`)
            .bind(crypto.randomUUID(), tenantId, id, s, ctx.auth!.userId, now)
        );
      }
    }
    if (canWriteClinical && String(d.conditionsText || '').trim()) {
      for (const s of String(d.conditionsText).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)) {
        stmts.push(
          db
            .prepare(`INSERT INTO patient_conditions (id, tenant_id, patient_id, name, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)`)
            .bind(crypto.randomUUID(), tenantId, id, s, now)
        );
      }
    }
    await db.batch(stmts);
    await logWorkerAudit(ctx, 'PATIENT_CREATED', 'patient', id, { patientNumber });
    return jsonResponse(await db.prepare(`SELECT * FROM patients WHERE id = ?`).bind(id).first(), 201);
  }

  let params = matchRoute(path, '/api/patients/:id');
  if (params && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'patients:read');
    if (err) return err;
    const tenantId = ctx.auth!.tenantId;
    const pid = params.id;
    const patient = await db.prepare(`SELECT * FROM patients WHERE id = ? AND tenant_id = ?`).bind(pid, tenantId).first<Record<string, unknown>>();
    if (!patient) return jsonResponse({ error: 'Patient introuvable' }, 404);

    const canClinical = ctx.auth!.permissions.includes('clinical:read');
    const canRx = ctx.auth!.permissions.includes('prescriptions:read');
    const canExams = ctx.auth!.permissions.includes('exams:read');
    const canInvoices = ctx.auth!.permissions.includes('invoices:manage') || ctx.auth!.permissions.includes('finance:reports');
    if (!canClinical) {
      patient.notes_clinical = '';
      patient.current_medications = '';
    }

    return jsonResponse({
      patient,
      contacts: (await db.prepare(`SELECT * FROM patient_contacts WHERE tenant_id = ? AND patient_id = ?`).bind(tenantId, pid).all()).results,
      allergies: canClinical ? (await db.prepare(`SELECT * FROM patient_allergies WHERE tenant_id = ? AND patient_id = ? ORDER BY created_at DESC`).bind(tenantId, pid).all()).results : [],
      conditions: canClinical ? (await db.prepare(`SELECT * FROM patient_conditions WHERE tenant_id = ? AND patient_id = ? ORDER BY created_at DESC`).bind(tenantId, pid).all()).results : [],
      history: canClinical ? (await db.prepare(`SELECT * FROM patient_history WHERE tenant_id = ? AND patient_id = ? ORDER BY event_date DESC, created_at DESC`).bind(tenantId, pid).all()).results : [],
      appointments: (await db.prepare(`SELECT * FROM appointments WHERE tenant_id = ? AND patient_id = ? ORDER BY appointment_date DESC, start_time DESC LIMIT 30`).bind(tenantId, pid).all()).results,
      consultations: canClinical ? (await db.prepare(`SELECT * FROM consultations WHERE tenant_id = ? AND patient_id = ? ORDER BY consulted_at DESC`).bind(tenantId, pid).all()).results : [],
      prescriptions: canRx ? (await db.prepare(`SELECT * FROM prescriptions WHERE tenant_id = ? AND patient_id = ? ORDER BY created_at DESC`).bind(tenantId, pid).all()).results : [],
      examinations: canExams ? (await db.prepare(`SELECT * FROM examination_orders WHERE tenant_id = ? AND patient_id = ? ORDER BY requested_date DESC`).bind(tenantId, pid).all()).results : [],
      documents: (await db.prepare(canClinical ? `SELECT * FROM documents WHERE tenant_id = ? AND patient_id = ? ORDER BY created_at DESC` : `SELECT * FROM documents WHERE tenant_id = ? AND patient_id = ? AND is_confidential = 0 ORDER BY created_at DESC`).bind(tenantId, pid).all()).results,
      invoices: canInvoices ? (await db.prepare(`SELECT * FROM invoices WHERE tenant_id = ? AND patient_id = ? ORDER BY issue_date DESC`).bind(tenantId, pid).all()).results : [],
      payments: canInvoices ? (await db.prepare(`SELECT * FROM payments WHERE tenant_id = ? AND patient_id = ? ORDER BY paid_at DESC`).bind(tenantId, pid).all()).results : [],
      access: { canClinical, canRx, canExams, canInvoices },
    });
  }

  if (params && method === 'PUT') {
    const err = requireWorkerPerm(ctx, 'patients:write');
    if (err) return err;
    const existing = await db.prepare(`SELECT * FROM patients WHERE id = ? AND tenant_id = ?`).bind(params.id, ctx.auth!.tenantId).first<Record<string, unknown>>();
    if (!existing) return jsonResponse({ error: 'Patient introuvable' }, 404);
    const d = (await readJsonBody<Record<string, unknown>>(request)) || {};
    const canClinical = ctx.auth!.permissions.includes('clinical:write');
    await db
      .prepare(
        `UPDATE patients SET first_name = ?, last_name = ?, date_of_birth = ?, gender = ?, phone = ?, email = ?, address = ?, city = ?, cin = ?, insurance_type = ?, insurance_number = ?, blood_group = ?, notes_admin = ?, notes_clinical = ?, current_medications = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND tenant_id = ?`
      )
      .bind(
        d.firstName ?? existing.first_name, d.lastName ?? existing.last_name, d.dateOfBirth ?? existing.date_of_birth, d.gender ?? existing.gender,
        d.phone ?? existing.phone, d.email ?? existing.email, d.address ?? existing.address, d.city ?? existing.city, d.cin ?? existing.cin,
        d.insuranceType ?? existing.insurance_type, d.insuranceNumber ?? existing.insurance_number, d.bloodGroup ?? existing.blood_group,
        d.notesAdmin ?? existing.notes_admin,
        canClinical ? (d.notesClinical ?? existing.notes_clinical) : existing.notes_clinical,
        canClinical ? (d.currentMedications ?? existing.current_medications) : existing.current_medications,
        new Date().toISOString(), params.id, ctx.auth!.tenantId
      )
      .run();
    await logWorkerAudit(ctx, 'PATIENT_UPDATED', 'patient', params.id);
    return jsonResponse(await db.prepare(`SELECT * FROM patients WHERE id = ?`).bind(params.id).first());
  }

  if (params && method === 'DELETE') {
    const err = requireWorkerDoctor(ctx);
    if (err) return err;
    await db.prepare(`UPDATE patients SET status = 'archived', revision = revision + 1, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(new Date().toISOString(), params.id, ctx.auth!.tenantId).run();
    await logWorkerAudit(ctx, 'PATIENT_ARCHIVED', 'patient', params.id);
    return jsonResponse({ ok: true });
  }

  params = matchRoute(path, '/api/patients/:id/allergies');
  if (params && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'clinical:write');
    if (err) return err;
    const d = await readJsonBody<{ substance?: string; severity?: string; reaction?: string }>(request);
    if (!d?.substance?.trim()) return jsonResponse({ error: 'Allergie invalide' }, 400);
    const id = crypto.randomUUID();
    await db.prepare(`INSERT INTO patient_allergies (id, tenant_id, patient_id, substance, severity, reaction, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, ctx.auth!.tenantId, params.id, d.substance.trim(), d.severity || 'moderate', d.reaction || '', ctx.auth!.userId, new Date().toISOString()).run();
    return jsonResponse({ id, substance: d.substance.trim() }, 201);
  }

  params = matchRoute(path, '/api/patients/:id/history');
  if (params && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'clinical:write');
    if (err) return err;
    const d = await readJsonBody<{ category?: string; title?: string; eventDate?: string; details?: string }>(request);
    if (!d?.title?.trim()) return jsonResponse({ error: 'Antécédent invalide' }, 400);
    const id = crypto.randomUUID();
    await db.prepare(`INSERT INTO patient_history (id, tenant_id, patient_id, category, title, event_date, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, ctx.auth!.tenantId, params.id, d.category || 'medical', d.title.trim(), d.eventDate || '', d.details || '', new Date().toISOString()).run();
    return jsonResponse({ id }, 201);
  }

  params = matchRoute(path, '/api/patients/:id/conditions');
  if (params && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'clinical:write');
    if (err) return err;
    const d = await readJsonBody<{ name?: string; onsetDate?: string; status?: string; notes?: string }>(request);
    if (!d?.name?.trim()) return jsonResponse({ error: 'Pathologie invalide' }, 400);
    const id = crypto.randomUUID();
    await db.prepare(`INSERT INTO patient_conditions (id, tenant_id, patient_id, name, onset_date, status, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, ctx.auth!.tenantId, params.id, d.name.trim(), d.onsetDate || '', d.status || 'active', d.notes || '', new Date().toISOString()).run();
    return jsonResponse({ id }, 201);
  }

  // ---------------- APPOINTMENTS ----------------
  if (path === '/api/appointments' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'appointments:manage');
    if (err) return err;
    const where = ['a.tenant_id = ?'];
    const p: unknown[] = [ctx.auth!.tenantId];
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const status = url.searchParams.get('status');
    if (from) { where.push('a.appointment_date >= ?'); p.push(from); }
    if (to) { where.push('a.appointment_date <= ?'); p.push(to); }
    if (status && status !== 'all') { where.push('a.status = ?'); p.push(status); }
    const { results } = await db
      .prepare(`SELECT a.*, p.first_name, p.last_name, p.patient_number, p.phone FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE ${where.join(' AND ')} ORDER BY a.appointment_date ASC, a.start_time ASC`)
      .bind(...p)
      .all();
    return jsonResponse({ items: results });
  }

  if (path === '/api/appointments' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'appointments:manage');
    if (err) return err;
    const d = await readJsonBody<Record<string, unknown>>(request);
    if (!d?.patientId || !d?.appointmentDate || !d?.startTime) return jsonResponse({ error: 'Rendez-vous invalide' }, 400);
    if (!d.allowDuplicate) {
      const conflict = await db.prepare(`SELECT id FROM appointments WHERE tenant_id = ? AND appointment_date = ? AND start_time = ? AND status NOT IN ('cancelled','no_show')`).bind(ctx.auth!.tenantId, d.appointmentDate, d.startTime).first();
      if (conflict) return jsonResponse({ error: 'Un rendez-vous existe déjà sur ce créneau horaire.', code: 'SLOT_CONFLICT' }, 409);
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db
      .prepare(`INSERT INTO appointments (id, tenant_id, clinic_id, patient_id, doctor_id, appointment_date, start_time, duration_min, reason, notes, status, priority, revision, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`)
      .bind(id, ctx.auth!.tenantId, ctx.auth!.clinicId, d.patientId, ctx.auth!.userId, d.appointmentDate, d.startTime, Number(d.durationMin || 20), String(d.reason || ''), String(d.notes || ''), String(d.status || 'scheduled'), String(d.priority || 'normal'), ctx.auth!.userId, now, now)
      .run();
    await logWorkerAudit(ctx, 'APPOINTMENT_CREATED', 'appointment', id);
    return jsonResponse(await db.prepare(`SELECT * FROM appointments WHERE id = ?`).bind(id).first(), 201);
  }

  params = matchRoute(path, '/api/appointments/:id');
  if (params && method === 'PUT') {
    const err = requireWorkerPerm(ctx, 'appointments:manage');
    if (err) return err;
    const existing = await db.prepare(`SELECT * FROM appointments WHERE id = ? AND tenant_id = ?`).bind(params.id, ctx.auth!.tenantId).first<Record<string, unknown>>();
    if (!existing) return jsonResponse({ error: 'Rendez-vous introuvable' }, 404);
    const d = (await readJsonBody<Record<string, unknown>>(request)) || {};
    const now = new Date().toISOString();
    await db.prepare(`UPDATE appointments SET status = ?, reason = ?, start_time = ?, appointment_date = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(d.status ?? existing.status, d.reason ?? existing.reason, d.startTime ?? existing.start_time, d.appointmentDate ?? existing.appointment_date, now, params.id, ctx.auth!.tenantId).run();
    if ((d.status === 'arrived' || d.status === 'waiting') && existing.status !== 'waiting' && existing.status !== 'arrived') {
      const today = getCasablancaToday();
      const maxPos = (await db.prepare(`SELECT COALESCE(MAX(position),0) as m FROM waiting_queue WHERE tenant_id = ? AND queue_date = ?`).bind(ctx.auth!.tenantId, today).first<{ m: number }>())?.m || 0;
      await db.prepare(`INSERT INTO waiting_queue (id, tenant_id, clinic_id, appointment_id, patient_id, queue_date, arrived_at, position, priority, status, reason_short, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`).bind(crypto.randomUUID(), ctx.auth!.tenantId, ctx.auth!.clinicId, params.id, existing.patient_id, today, now, maxPos + 1, existing.priority || 'normal', String(existing.reason || '').slice(0, 80), now, now).run();
    }
    return jsonResponse(await db.prepare(`SELECT * FROM appointments WHERE id = ?`).bind(params.id).first());
  }

  // ---------------- WAITING ROOM ----------------
  if (path === '/api/waiting-room' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'appointments:manage');
    if (err) return err;
    const date = url.searchParams.get('date') || getCasablancaToday();
    const { results } = await db
      .prepare(`SELECT w.*, p.first_name, p.last_name, p.patient_number, p.phone, a.start_time as appointment_time FROM waiting_queue w JOIN patients p ON p.id = w.patient_id LEFT JOIN appointments a ON a.id = w.appointment_id WHERE w.tenant_id = ? AND w.queue_date = ? ORDER BY CASE w.status WHEN 'in_consultation' THEN 0 WHEN 'waiting' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END, w.position ASC`)
      .bind(ctx.auth!.tenantId, date)
      .all();
    return jsonResponse({ items: results, date });
  }

  if (path === '/api/waiting-room' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'appointments:manage');
    if (err) return err;
    const d = await readJsonBody<{ patientId?: string; priority?: string; reasonShort?: string }>(request);
    if (!d?.patientId) return jsonResponse({ error: 'Patient requis' }, 400);
    const today = getCasablancaToday();
    const now = new Date().toISOString();
    const maxPos = (await db.prepare(`SELECT COALESCE(MAX(position),0) as m FROM waiting_queue WHERE tenant_id = ? AND queue_date = ?`).bind(ctx.auth!.tenantId, today).first<{ m: number }>())?.m || 0;
    const id = crypto.randomUUID();
    await db.prepare(`INSERT INTO waiting_queue (id, tenant_id, clinic_id, patient_id, queue_date, arrived_at, position, priority, status, reason_short, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`).bind(id, ctx.auth!.tenantId, ctx.auth!.clinicId, d.patientId, today, now, maxPos + 1, d.priority || 'normal', d.reasonShort || '', now, now).run();
    return jsonResponse({ id }, 201);
  }

  if (path === '/api/waiting-room/reorder' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'appointments:manage');
    if (err) return err;
    const d = await readJsonBody<{ orderedIds?: string[] }>(request);
    if (!Array.isArray(d?.orderedIds)) return jsonResponse({ error: 'Liste invalide' }, 400);
    const now = new Date().toISOString();
    await db.batch(d.orderedIds.map((id, i) => db.prepare(`UPDATE waiting_queue SET position = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(i + 1, now, id, ctx.auth!.tenantId)));
    return jsonResponse({ ok: true });
  }

  params = matchRoute(path, '/api/waiting-room/:id');
  if (params && method === 'PUT') {
    const err = requireWorkerPerm(ctx, 'appointments:manage');
    if (err) return err;
    const d = (await readJsonBody<{ status?: string; priority?: string }>(request)) || {};
    const now = new Date().toISOString();
    await db.prepare(`UPDATE waiting_queue SET status = COALESCE(?, status), priority = COALESCE(?, priority), updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(d.status ?? null, d.priority ?? null, now, params.id, ctx.auth!.tenantId).run();
    return jsonResponse({ ok: true });
  }

  // ---------------- CONSULTATIONS ----------------
  if (path === '/api/consultations' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'clinical:read');
    if (err) return err;
    const { results } = await db
      .prepare(`SELECT c.*, p.first_name, p.last_name, p.patient_number, p.date_of_birth, p.gender FROM consultations c JOIN patients p ON p.id = c.patient_id WHERE c.tenant_id = ? ORDER BY c.consulted_at DESC LIMIT 100`)
      .bind(ctx.auth!.tenantId)
      .all();
    return jsonResponse({ items: results });
  }

  if (path === '/api/consultations' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'clinical:write');
    if (err) return err;
    const d = await readJsonBody<Record<string, unknown>>(request);
    if (!d?.patientId) return jsonResponse({ error: 'Patient requis' }, 400);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.batch([
      db
        .prepare(`INSERT INTO consultations (id, tenant_id, clinic_id, patient_id, doctor_id, consulted_at, reason, symptoms, observations, bp_systolic, bp_diastolic, temperature_c, weight_kg, height_cm, pulse_bpm, spo2_pct, diagnosis, treatment_plan, medical_notes, follow_up_date, status, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?)`)
        .bind(id, ctx.auth!.tenantId, ctx.auth!.clinicId, d.patientId, ctx.auth!.userId, now, d.reason || '', d.symptoms || '', d.observations || '', d.bpSystolic ?? null, d.bpDiastolic ?? null, d.temperatureC ?? null, d.weightKg ?? null, d.heightCm ?? null, d.pulseBpm ?? null, d.spo2Pct ?? null, d.diagnosis || '', d.treatmentPlan || '', d.medicalNotes || '', d.followUpDate || '', now, now),
      db.prepare(`UPDATE patients SET last_visit_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(now, now, d.patientId, ctx.auth!.tenantId),
    ]);
    await logWorkerAudit(ctx, 'CONSULTATION_CREATED', 'consultation', id);
    return jsonResponse(await db.prepare(`SELECT * FROM consultations WHERE id = ?`).bind(id).first(), 201);
  }

  params = matchRoute(path, '/api/consultations/:id/finalize');
  if (params && method === 'POST') {
    const err = requireWorkerDoctor(ctx);
    if (err) return err;
    const now = new Date().toISOString();
    await db.prepare(`UPDATE consultations SET status = 'finalized', finalized_at = ?, finalized_by = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'draft'`).bind(now, ctx.auth!.userId, now, params.id, ctx.auth!.tenantId).run();
    await logWorkerAudit(ctx, 'CONSULTATION_FINALIZED', 'consultation', params.id);
    return jsonResponse(await db.prepare(`SELECT * FROM consultations WHERE id = ?`).bind(params.id).first());
  }

  params = matchRoute(path, '/api/consultations/:id/amendments');
  if (params && method === 'POST') {
    const err = requireWorkerDoctor(ctx);
    if (err) return err;
    const d = await readJsonBody<{ reason?: string; diagnosis?: string; medicalNotes?: string }>(request);
    if (!d?.reason || d.reason.length < 5) return jsonResponse({ error: 'Motif obligatoire pour un avenant.' }, 400);
    const existing = await db.prepare(`SELECT * FROM consultations WHERE id = ? AND tenant_id = ?`).bind(params.id, ctx.auth!.tenantId).first<Record<string, unknown>>();
    if (!existing) return jsonResponse({ error: 'Consultation introuvable' }, 404);
    const now = new Date().toISOString();
    const amendId = crypto.randomUUID();
    await db.batch([
      db.prepare(`INSERT INTO consultation_amendments (id, tenant_id, consultation_id, previous_snapshot_json, new_snapshot_json, reason, amended_by, amended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(amendId, ctx.auth!.tenantId, params.id, JSON.stringify(existing), JSON.stringify(d), d.reason, ctx.auth!.userId, now),
      db.prepare(`UPDATE consultations SET diagnosis = COALESCE(?, diagnosis), medical_notes = COALESCE(?, medical_notes), revision = revision + 1, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(d.diagnosis ?? null, d.medicalNotes ?? null, now, params.id, ctx.auth!.tenantId),
    ]);
    await logWorkerAudit(ctx, 'CONSULTATION_AMENDED', 'consultation', params.id, { amendId });
    return jsonResponse({ amendId }, 201);
  }

  // ---------------- MEDICATIONS ----------------
  if (path === '/api/medications/export' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'prescriptions:read');
    if (err) return err;
    const { results } = await db.prepare(`SELECT name, brand, generic_name, active_ingredient, form, strength, packaging FROM medications WHERE tenant_id = ? AND archived = 0 ORDER BY name ASC`).bind(ctx.auth!.tenantId).all<Record<string, unknown>>();
    const header = ['Nom', 'Marque', 'DCI', 'Principe actif', 'Forme', 'Dosage', 'Conditionnement'].map(sanitizeCsvCell).join(',');
    const lines = results.map((r) => [r.name, r.brand, r.generic_name, r.active_ingredient, r.form, r.strength, r.packaging].map(sanitizeCsvCell).join(','));
    return csvResponse([header, ...lines].join('\n'), 'catalogue_medicaments_eyame_reda.csv');
  }

  if (path === '/api/medications' && method === 'GET') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    const search = (url.searchParams.get('search') || '').trim().toLowerCase();
    const { results } = search
      ? await db.prepare(`SELECT * FROM medications WHERE tenant_id = ? AND archived = 0 AND (lower(name) LIKE ? OR lower(generic_name) LIKE ?) ORDER BY name ASC LIMIT 300`).bind(ctx.auth!.tenantId, `%${search}%`, `%${search}%`).all()
      : await db.prepare(`SELECT * FROM medications WHERE tenant_id = ? AND archived = 0 ORDER BY name ASC LIMIT 300`).bind(ctx.auth!.tenantId).all();
    return jsonResponse({ items: results });
  }

  if (path === '/api/medications' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'prescriptions:write');
    if (err) return err;
    const d = await readJsonBody<Record<string, string>>(request);
    if (!d?.name?.trim()) return jsonResponse({ error: 'Nom requis' }, 400);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.prepare(`INSERT INTO medications (id, tenant_id, name, brand, generic_name, active_ingredient, form, strength, packaging, notes, archived, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`).bind(id, ctx.auth!.tenantId, d.name, d.brand || '', d.genericName || '', d.activeIngredient || '', d.form || '', d.strength || '', d.packaging || '', d.notes || '', now, now).run();
    return jsonResponse({ id, name: d.name }, 201);
  }

  // ---------------- PRESCRIPTIONS ----------------
  if (path === '/api/prescriptions' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'prescriptions:read');
    if (err) return err;
    const { results } = await db.prepare(`SELECT pr.*, p.first_name, p.last_name, p.patient_number FROM prescriptions pr JOIN patients p ON p.id = pr.patient_id WHERE pr.tenant_id = ? ORDER BY pr.created_at DESC LIMIT 100`).bind(ctx.auth!.tenantId).all<Record<string, unknown>>();
    const items = await Promise.all(
      results.map(async (r) => ({
        ...r,
        items: (await db.prepare(`SELECT * FROM prescription_items WHERE prescription_id = ? AND tenant_id = ? ORDER BY sort_order ASC`).bind(String(r.id), ctx.auth!.tenantId).all()).results,
      }))
    );
    return jsonResponse({ items });
  }

  if (path === '/api/prescriptions' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'prescriptions:write');
    if (err) return err;
    const d = await readJsonBody<{ patientId?: string; language?: string; doctorNotes?: string; items?: Array<Record<string, string>> }>(request);
    if (!d?.patientId || !Array.isArray(d.items) || d.items.length === 0) return jsonResponse({ error: 'Ordonnance invalide' }, 400);
    const id = crypto.randomUUID();
    const rxNum = await nextWorkerSequence(db, 'prescriptions', 'ORD', ctx.auth!.tenantId);
    const now = new Date().toISOString();
    await db.batch([
      db.prepare(`INSERT INTO prescriptions (id, tenant_id, clinic_id, patient_id, doctor_id, prescription_number, language, doctor_notes, status, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?)`).bind(id, ctx.auth!.tenantId, ctx.auth!.clinicId, d.patientId, ctx.auth!.userId, rxNum, d.language || 'fr', d.doctorNotes || '', now, now),
      ...d.items.map((it, idx) =>
        db.prepare(`INSERT INTO prescription_items (id, tenant_id, prescription_id, medication_name, dosage, frequency, duration, quantity, instructions, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), ctx.auth!.tenantId, id, it.medicationName || '', it.dosage || '', it.frequency || '', it.duration || '', it.quantity || '', it.instructions || '', idx)
      ),
    ]);
    await logWorkerAudit(ctx, 'PRESCRIPTION_CREATED', 'prescription', id, { prescriptionNumber: rxNum });
    return jsonResponse({ id, prescription_number: rxNum, status: 'draft' }, 201);
  }

  params = matchRoute(path, '/api/prescriptions/:id/approve');
  if (params && method === 'POST') {
    const err = requireWorkerDoctor(ctx);
    if (err) return err;
    const now = new Date().toISOString();
    await db.prepare(`UPDATE prescriptions SET status = 'signed', approved_at = ?, approved_by = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(now, ctx.auth!.userId, now, params.id, ctx.auth!.tenantId).run();
    await logWorkerAudit(ctx, 'PRESCRIPTION_SIGNED', 'prescription', params.id);
    return jsonResponse({ ok: true, status: 'signed', approved_at: now });
  }

  // ---------------- EXAMINATIONS ----------------
  if (path === '/api/examinations' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'exams:read');
    if (err) return err;
    const type = url.searchParams.get('type');
    const { results } = type === 'laboratory' || type === 'radiology'
      ? await db.prepare(`SELECT e.*, p.first_name, p.last_name, p.patient_number FROM examination_orders e JOIN patients p ON p.id = e.patient_id WHERE e.tenant_id = ? AND e.exam_type = ? ORDER BY e.requested_date DESC`).bind(ctx.auth!.tenantId, type).all<Record<string, unknown>>()
      : await db.prepare(`SELECT e.*, p.first_name, p.last_name, p.patient_number FROM examination_orders e JOIN patients p ON p.id = e.patient_id WHERE e.tenant_id = ? ORDER BY e.requested_date DESC`).bind(ctx.auth!.tenantId).all<Record<string, unknown>>();
    const items = await Promise.all(
      results.map(async (r) => ({
        ...r,
        results: (await db.prepare(`SELECT * FROM examination_results WHERE order_id = ? ORDER BY recorded_at DESC`).bind(String(r.id)).all()).results,
      }))
    );
    return jsonResponse({ items });
  }

  if (path === '/api/examinations' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'exams:write');
    if (err) return err;
    const d = await readJsonBody<Record<string, string>>(request);
    if (!d?.patientId || !d?.title || (d.examType !== 'laboratory' && d.examType !== 'radiology')) return jsonResponse({ error: 'Examen invalide' }, 400);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.prepare(`INSERT INTO examination_orders (id, tenant_id, patient_id, doctor_id, exam_type, title, body_area, facility_name, requested_date, status, clinical_notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?)`).bind(id, ctx.auth!.tenantId, d.patientId, ctx.auth!.userId, d.examType, d.title, d.bodyArea || '', d.facilityName || '', getCasablancaToday(), d.clinicalNotes || '', now, now).run();
    return jsonResponse({ id }, 201);
  }

  params = matchRoute(path, '/api/examinations/:id');
  if (params && method === 'PUT') {
    const err = requireWorkerPerm(ctx, 'exams:write');
    if (err) return err;
    const d = (await readJsonBody<{ status?: string; doctorComments?: string }>(request)) || {};
    if (d.status === 'reviewed' && ctx.auth!.roleCode !== 'DOCTOR') return jsonResponse({ error: 'Seul le médecin peut valider une interprétation.' }, 403);
    await db.prepare(`UPDATE examination_orders SET status = COALESCE(?, status), doctor_comments = COALESCE(?, doctor_comments), updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(d.status ?? null, d.doctorComments ?? null, new Date().toISOString(), params.id, ctx.auth!.tenantId).run();
    return jsonResponse({ ok: true });
  }

  params = matchRoute(path, '/api/examinations/:id/results');
  if (params && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'exams:write');
    if (err) return err;
    const d = await readJsonBody<{ summary?: string; doctorComments?: string }>(request);
    if (!d?.summary) return jsonResponse({ error: 'Résumé requis' }, 400);
    const now = new Date().toISOString();
    await db.batch([
      db.prepare(`INSERT INTO examination_results (id, tenant_id, order_id, summary, recorded_at) VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), ctx.auth!.tenantId, params.id, d.summary, now),
      db.prepare(`UPDATE examination_orders SET status = 'results_received', doctor_comments = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(d.doctorComments || '', now, params.id, ctx.auth!.tenantId),
    ]);
    return jsonResponse({ ok: true }, 201);
  }

  return null;
}
