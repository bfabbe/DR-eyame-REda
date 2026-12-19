import {
  base64ToBytes,
  encryptAesGcm,
  getCasablancaMonthPrefix,
  getCasablancaToday,
  isSafeStorageKey,
  sanitizeCsvCell,
  sha256Hex,
  hashPasswordWorker,
} from './crypto.ts';
import {
  logWorkerAudit,
  nextWorkerSequence,
  requireWorkerAuth,
  requireWorkerDoctor,
  requireWorkerPerm,
} from './db.ts';
import { csvResponse, jsonResponse, matchRoute, readJsonBody, SECURITY_HEADERS, type WorkerRequestContext } from './types.ts';

const ALLOWED_MIME = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain']);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export async function handleAdminRoutes(ctx: WorkerRequestContext): Promise<Response | null> {
  const { method, path, env, url, request } = ctx;
  const db = env.DB;

  if (path === '/api/health' && method === 'GET') {
    return jsonResponse({ status: 'ok', app: env.APP_NAME || 'Dr Eyame Reda', runtime: 'cloudflare-workers', timezone: 'Africa/Casablanca' });
  }

  if (path === '/api/ai/status' && method === 'GET') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    return jsonResponse({
      configured: false,
      status: 'unavailable',
      message: 'Le module d’assistance IA est désactivé par défaut afin de protéger la confidentialité des données médicales conformément à la loi marocaine 09-08 et aux exigences CNDP.',
    });
  }

  // ---------------- DOCUMENTS (Cloudflare R2 private bucket) ----------------
  if (path === '/api/documents' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'documents:manage');
    if (err) return err;
    const canClinical = ctx.auth!.permissions.includes('clinical:read');
    const { results } = await db
      .prepare(
        canClinical
          ? `SELECT d.*, p.first_name, p.last_name FROM documents d LEFT JOIN patients p ON p.id = d.patient_id WHERE d.tenant_id = ? ORDER BY d.created_at DESC LIMIT 150`
          : `SELECT d.*, p.first_name, p.last_name FROM documents d LEFT JOIN patients p ON p.id = d.patient_id WHERE d.tenant_id = ? AND d.is_confidential = 0 ORDER BY d.created_at DESC LIMIT 150`
      )
      .bind(ctx.auth!.tenantId)
      .all();
    return jsonResponse({ items: results });
  }

  if (path === '/api/documents' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'documents:manage');
    if (err) return err;
    const d = await readJsonBody<Record<string, unknown>>(request);
    if (!d?.title) return jsonResponse({ error: 'Titre requis' }, 400);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db
      .prepare(`INSERT INTO documents (id, tenant_id, clinic_id, patient_id, doc_type, title, language, body_content, status, is_confidential, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, ctx.auth!.tenantId, ctx.auth!.clinicId, d.patientId || null, d.docType || 'certificate', d.title, d.language || 'fr', d.bodyContent || '', d.status || 'draft', d.isConfidential ? 1 : 0, ctx.auth!.userId, now, now)
      .run();
    await logWorkerAudit(ctx, 'DOCUMENT_CREATED', 'document', id);
    return jsonResponse({ id }, 201);
  }

  if (path === '/api/documents/upload' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'documents:manage');
    if (err) return err;
    const d = await readJsonBody<{ title?: string; filename?: string; mimeType?: string; base64Content?: string; patientId?: string; isConfidential?: boolean }>(request);
    if (!d?.filename || !d?.mimeType || !d?.base64Content) return jsonResponse({ error: 'Fichier invalide' }, 400);
    if (!ALLOWED_MIME.has(d.mimeType)) return jsonResponse({ error: 'Type de fichier non autorisé.' }, 415);
    const bytes = base64ToBytes(d.base64Content);
    if (bytes.byteLength > MAX_UPLOAD_BYTES) return jsonResponse({ error: 'Fichier trop volumineux (max 10 Mo).' }, 413);

    const extMatch = d.filename.match(/\.[a-zA-Z0-9]{1,8}$/);
    const storageKey = `${crypto.randomUUID()}${extMatch ? extMatch[0].toLowerCase() : '.bin'}`;
    if (!isSafeStorageKey(storageKey)) return jsonResponse({ error: 'Clé de stockage invalide' }, 400);

    await env.DOCUMENTS_BUCKET.put(storageKey, bytes, { httpMetadata: { contentType: d.mimeType } });
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db
      .prepare(`INSERT INTO documents (id, tenant_id, clinic_id, patient_id, doc_type, title, language, body_content, storage_key, original_filename, mime_type, size_bytes, status, is_confidential, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'attachment', ?, 'fr', '', ?, ?, ?, ?, 'finalized', ?, ?, ?, ?)`)
      .bind(id, ctx.auth!.tenantId, ctx.auth!.clinicId, d.patientId || null, d.title || d.filename, storageKey, d.filename.slice(0, 180), d.mimeType, bytes.byteLength, d.isConfidential === false ? 0 : 1, ctx.auth!.userId, now, now)
      .run();
    await logWorkerAudit(ctx, 'DOCUMENT_UPLOADED', 'document', id, { size: bytes.byteLength });
    return jsonResponse({ id, storage_key: storageKey }, 201);
  }

  let params = matchRoute(path, '/api/documents/:id/download');
  if (params && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'documents:manage');
    if (err) return err;
    const doc = await db.prepare(`SELECT id, storage_key, original_filename, mime_type, is_confidential FROM documents WHERE id = ? AND tenant_id = ?`).bind(params.id, ctx.auth!.tenantId).first<{ id: string; storage_key: string | null; original_filename: string | null; mime_type: string | null; is_confidential: number }>();
    if (!doc || !doc.storage_key || !isSafeStorageKey(doc.storage_key)) return jsonResponse({ error: 'Fichier introuvable' }, 404);
    if (doc.is_confidential === 1 && !ctx.auth!.permissions.includes('clinical:read')) return jsonResponse({ error: 'Document médical confidentiel.' }, 403);
    const obj = await env.DOCUMENTS_BUCKET.get(doc.storage_key);
    if (!obj) return jsonResponse({ error: 'Objet absent de R2' }, 404);
    await logWorkerAudit(ctx, 'DOCUMENT_DOWNLOADED', 'document', doc.id);
    return new Response(obj.body, {
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': doc.mime_type || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(doc.original_filename || 'document')}"`,
      },
    });
  }

  // ---------------- INVOICES & PAYMENTS ----------------
  if (path === '/api/invoices' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'invoices:manage');
    if (err) return err;
    const { results } = await db.prepare(`SELECT i.*, p.first_name, p.last_name, p.patient_number FROM invoices i JOIN patients p ON p.id = i.patient_id WHERE i.tenant_id = ? ORDER BY i.issue_date DESC LIMIT 200`).bind(ctx.auth!.tenantId).all<Record<string, unknown>>();
    const items = await Promise.all(
      results.map(async (inv) => ({
        ...inv,
        items: (await db.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ?`).bind(String(inv.id)).all()).results,
        payments: (await db.prepare(`SELECT * FROM payments WHERE invoice_id = ? ORDER BY paid_at DESC`).bind(String(inv.id)).all()).results,
      }))
    );
    return jsonResponse({ items });
  }

  if (path === '/api/invoices' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'invoices:manage');
    if (err) return err;
    const d = await readJsonBody<{ patientId?: string; serviceLabel?: string; discountCentimes?: number; insuranceType?: string; items?: Array<{ label: string; quantity: number; unitPriceCentimes: number }> }>(request);
    if (!d?.patientId || !Array.isArray(d.items) || d.items.length === 0) return jsonResponse({ error: 'Facture invalide' }, 400);
    const subtotal = d.items.reduce((a, it) => a + Math.max(1, Math.floor(it.quantity)) * Math.max(0, Math.floor(it.unitPriceCentimes)), 0);
    const discount = Math.min(subtotal, Math.max(0, Math.floor(d.discountCentimes || 0)));
    const total = subtotal - discount;
    const id = crypto.randomUUID();
    const invNum = await nextWorkerSequence(db, 'invoices', 'FAC', ctx.auth!.tenantId);
    const now = new Date().toISOString();

    await db.batch([
      db.prepare(`INSERT INTO invoices (id, tenant_id, clinic_id, patient_id, invoice_number, issue_date, service_label, description, subtotal_centimes, discount_centimes, total_centimes, paid_centimes, balance_centimes, status, insurance_type, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`).bind(id, ctx.auth!.tenantId, ctx.auth!.clinicId, d.patientId, invNum, getCasablancaToday(), d.serviceLabel || 'Consultation médicale', subtotal, discount, total, total, total === 0 ? 'paid' : 'unpaid', d.insuranceType || 'NONE', ctx.auth!.userId, now, now),
      ...d.items.map((it) => {
        const qty = Math.max(1, Math.floor(it.quantity));
        const unit = Math.max(0, Math.floor(it.unitPriceCentimes));
        return db.prepare(`INSERT INTO invoice_items (id, tenant_id, invoice_id, label, quantity, unit_price_centimes, total_centimes) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), ctx.auth!.tenantId, id, it.label, qty, unit, qty * unit);
      }),
    ]);
    await logWorkerAudit(ctx, 'INVOICE_CREATED', 'invoice', id, { invoiceNumber: invNum, totalCentimes: total });
    return jsonResponse({ id, invoice_number: invNum }, 201);
  }

  if (path === '/api/payments' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'invoices:manage');
    if (err) return err;
    const { results } = await db.prepare(`SELECT pay.*, i.invoice_number, p.first_name, p.last_name FROM payments pay JOIN invoices i ON i.id = pay.invoice_id JOIN patients p ON p.id = pay.patient_id WHERE pay.tenant_id = ? ORDER BY pay.paid_at DESC LIMIT 200`).bind(ctx.auth!.tenantId).all();
    return jsonResponse({ items: results });
  }

  if (path === '/api/payments' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'invoices:manage');
    if (err) return err;
    const d = await readJsonBody<{ invoiceId?: string; amountCentimes?: number; method?: string; reference?: string; notes?: string }>(request);
    if (!d?.invoiceId || !d.amountCentimes || d.amountCentimes < 1) return jsonResponse({ error: 'Paiement invalide' }, 400);
    const inv = await db.prepare(`SELECT id, patient_id, total_centimes, paid_centimes, balance_centimes FROM invoices WHERE id = ? AND tenant_id = ?`).bind(d.invoiceId, ctx.auth!.tenantId).first<{ id: string; patient_id: string; total_centimes: number; paid_centimes: number; balance_centimes: number }>();
    if (!inv) return jsonResponse({ error: 'Facture introuvable' }, 404);
    const amount = Math.floor(d.amountCentimes);
    if (amount > inv.balance_centimes) return jsonResponse({ error: 'Montant supérieur au solde dû.' }, 400);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const nextPaid = inv.paid_centimes + amount;
    const nextBal = inv.total_centimes - nextPaid;
    const nextStatus = nextBal === 0 ? 'paid' : 'partial';
    await db.batch([
      db.prepare(`INSERT INTO payments (id, tenant_id, invoice_id, patient_id, amount_centimes, method, reference, notes, paid_at, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, ctx.auth!.tenantId, inv.id, inv.patient_id, amount, d.method || 'cash', d.reference || '', d.notes || '', now, ctx.auth!.userId, now),
      db.prepare(`UPDATE invoices SET paid_centimes = ?, balance_centimes = ?, status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(nextPaid, nextBal, nextStatus, now, inv.id, ctx.auth!.tenantId),
    ]);
    await logWorkerAudit(ctx, 'PAYMENT_RECORDED', 'payment', id, { amountCentimes: amount });
    return jsonResponse({ id, status: nextStatus, balanceCentimes: nextBal }, 201);
  }

  // ---------------- EXPENSES & REPORTS ----------------
  if (path === '/api/expenses' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'finance:reports');
    if (err) return err;
    const { results } = await db.prepare(`SELECT * FROM expenses WHERE tenant_id = ? ORDER BY expense_date DESC LIMIT 200`).bind(ctx.auth!.tenantId).all();
    return jsonResponse({ items: results });
  }

  if (path === '/api/expenses' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'finance:reports');
    if (err) return err;
    const d = await readJsonBody<{ category?: string; description?: string; amountCentimes?: number; expenseDate?: string; paymentMethod?: string; supplierName?: string }>(request);
    if (!d?.description || !d.amountCentimes || d.amountCentimes < 1) return jsonResponse({ error: 'Dépense invalide' }, 400);
    const id = crypto.randomUUID();
    await db.prepare(`INSERT INTO expenses (id, tenant_id, category, description, amount_centimes, expense_date, payment_method, supplier_name, notes, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`).bind(id, ctx.auth!.tenantId, d.category || 'other', d.description, Math.floor(d.amountCentimes), d.expenseDate || getCasablancaToday(), d.paymentMethod || 'cash', d.supplierName || '', ctx.auth!.userId, new Date().toISOString()).run();
    return jsonResponse({ id }, 201);
  }

  if (path === '/api/reports/financial/csv' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'finance:reports');
    if (err) return err;
    const m = url.searchParams.get('month') || getCasablancaMonthPrefix();
    const { results } = await db.prepare(`SELECT pay.paid_at, i.invoice_number, p.first_name || ' ' || p.last_name as patient_name, pay.method, pay.amount_centimes FROM payments pay JOIN invoices i ON i.id = pay.invoice_id JOIN patients p ON p.id = pay.patient_id WHERE pay.tenant_id = ? AND substr(pay.paid_at,1,7) = ? ORDER BY pay.paid_at ASC`).bind(ctx.auth!.tenantId, m).all<Record<string, unknown>>();
    const header = ['Date', 'Facture', 'Patient', 'Mode', 'Montant (MAD)'].map(sanitizeCsvCell).join(',');
    const lines = results.map((r) => [r.paid_at, r.invoice_number, r.patient_name, r.method, (Number(r.amount_centimes) / 100).toFixed(2)].map(sanitizeCsvCell).join(','));
    return csvResponse([header, ...lines].join('\n'), `rapport_financier_${m}.csv`);
  }

  if (path === '/api/reports/financial' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'finance:reports');
    if (err) return err;
    const tenantId = ctx.auth!.tenantId;
    const monthPrefix = url.searchParams.get('month') || getCasablancaMonthPrefix();
    const yearPrefix = monthPrefix.slice(0, 4);
    const today = getCasablancaToday();

    const dailyRevenue = (await db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM payments WHERE tenant_id = ? AND substr(paid_at,1,10) = ?`).bind(tenantId, today).first<{ t: number }>())?.t || 0;
    const monthlyRevenue = (await db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM payments WHERE tenant_id = ? AND substr(paid_at,1,7) = ?`).bind(tenantId, monthPrefix).first<{ t: number }>())?.t || 0;
    const annualRevenue = (await db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM payments WHERE tenant_id = ? AND substr(paid_at,1,4) = ?`).bind(tenantId, yearPrefix).first<{ t: number }>())?.t || 0;
    const monthlyExpenses = (await db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM expenses WHERE tenant_id = ? AND substr(expense_date,1,7) = ?`).bind(tenantId, monthPrefix).first<{ t: number }>())?.t || 0;
    const outstanding = (await db.prepare(`SELECT COALESCE(SUM(balance_centimes),0) as t FROM invoices WHERE tenant_id = ? AND status IN ('unpaid','partial')`).bind(tenantId).first<{ t: number }>())?.t || 0;
    const consultationsCount = (await db.prepare(`SELECT COUNT(*) as c FROM consultations WHERE tenant_id = ? AND substr(consulted_at,1,7) = ?`).bind(tenantId, monthPrefix).first<{ c: number }>())?.c || 0;
    const byMethod = (await db.prepare(`SELECT method, COALESCE(SUM(amount_centimes),0) as total_centimes, COUNT(*) as count FROM payments WHERE tenant_id = ? AND substr(paid_at,1,7) = ? GROUP BY method`).bind(tenantId, monthPrefix).all()).results;
    const monthlySeries = [];
    for (let m = 1; m <= 12; m++) {
      const mKey = `${yearPrefix}-${String(m).padStart(2, '0')}`;
      const rev = (await db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM payments WHERE tenant_id = ? AND substr(paid_at,1,7) = ?`).bind(tenantId, mKey).first<{ t: number }>())?.t || 0;
      const exp = (await db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM expenses WHERE tenant_id = ? AND substr(expense_date,1,7) = ?`).bind(tenantId, mKey).first<{ t: number }>())?.t || 0;
      monthlySeries.push({ month: mKey, revenueMad: rev / 100, expensesMad: exp / 100 });
    }
    return jsonResponse({ month: monthPrefix, dailyRevenueCentimes: dailyRevenue, monthlyRevenueCentimes: monthlyRevenue, annualRevenueCentimes: annualRevenue, monthlyExpensesCentimes: monthlyExpenses, netMonthlyCentimes: monthlyRevenue - monthlyExpenses, outstandingCentimes: outstanding, consultationsCount, byMethod, monthlySeries });
  }

  // ---------------- INVENTORY ----------------
  if (path === '/api/inventory' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'inventory:manage');
    if (err) return err;
    return jsonResponse({ items: (await db.prepare(`SELECT * FROM inventory WHERE tenant_id = ? ORDER BY name ASC`).bind(ctx.auth!.tenantId).all()).results });
  }
  if (path === '/api/inventory' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'inventory:manage');
    if (err) return err;
    const d = await readJsonBody<Record<string, unknown>>(request);
    if (!d?.name) return jsonResponse({ error: 'Article invalide' }, 400);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.prepare(`INSERT INTO inventory (id, tenant_id, name, category, sku, quantity, min_threshold, unit, unit_cost_centimes, expiry_date, supplier_name, created_at, updated_at) VALUES (?, ?, ?, ?, '', ?, ?, ?, 0, ?, '', ?, ?)`).bind(id, ctx.auth!.tenantId, d.name, d.category || 'consumable', Number(d.quantity || 0), Number(d.minThreshold || 5), d.unit || 'unité', d.expiryDate || '', now, now).run();
    return jsonResponse({ id }, 201);
  }
  params = matchRoute(path, '/api/inventory/:id');
  if (params && method === 'PUT') {
    const err = requireWorkerPerm(ctx, 'inventory:manage');
    if (err) return err;
    const d = (await readJsonBody<{ quantity?: number }>(request)) || {};
    await db.prepare(`UPDATE inventory SET quantity = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(Math.max(0, Number(d.quantity || 0)), new Date().toISOString(), params.id, ctx.auth!.tenantId).run();
    return jsonResponse({ ok: true });
  }

  // ---------------- STAFF & PERMISSIONS ----------------
  if (path === '/api/staff' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'staff:manage');
    if (err) return err;
    const { results } = await db.prepare(`SELECT u.id, u.username, u.email, u.full_name, u.title, u.phone, u.status, u.language, u.last_login_at, u.created_at, ur.role_code FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.tenant_id = ? ORDER BY u.created_at ASC`).bind(ctx.auth!.tenantId).all();
    return jsonResponse({ items: results });
  }
  if (path === '/api/staff' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'staff:manage');
    if (err) return err;
    const d = await readJsonBody<{ fullName?: string; username?: string; email?: string; title?: string; roleCode?: string; password?: string }>(request);
    if (!d?.fullName || !d?.username || !d?.email || !d?.password || d.password.length < 8) return jsonResponse({ error: 'Informations invalides.' }, 400);
    const { hash, salt } = await hashPasswordWorker(d.password);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.batch([
      db.prepare(`INSERT INTO users (id, tenant_id, clinic_id, username, email, full_name, title, password_hash, password_salt, language, theme, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'fr', 'light', 'active', ?, ?)`).bind(id, ctx.auth!.tenantId, ctx.auth!.clinicId, d.username.toLowerCase(), d.email.toLowerCase(), d.fullName, d.title || '', hash, salt, now, now),
      db.prepare(`INSERT INTO user_roles (user_id, role_code, assigned_at) VALUES (?, ?, ?)`).bind(id, d.roleCode || 'SECRETARY', now),
    ]);
    await logWorkerAudit(ctx, 'STAFF_CREATED', 'user', id, { roleCode: d.roleCode });
    return jsonResponse({ id }, 201);
  }
  params = matchRoute(path, '/api/staff/:id');
  if (params && method === 'PUT') {
    const err = requireWorkerPerm(ctx, 'staff:manage');
    if (err) return err;
    const d = (await readJsonBody<{ status?: string }>(request)) || {};
    if (d.status === 'active' || d.status === 'inactive') {
      const now = new Date().toISOString();
      await db.prepare(`UPDATE users SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(d.status, now, params.id, ctx.auth!.tenantId).run();
      if (d.status === 'inactive') await db.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND tenant_id = ?`).bind(now, params.id, ctx.auth!.tenantId).run();
    }
    return jsonResponse({ ok: true });
  }
  if (path === '/api/permissions/matrix' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'staff:manage');
    if (err) return err;
    return jsonResponse({
      permissions: (await db.prepare(`SELECT * FROM permissions ORDER BY category, code`).all()).results,
      matrix: (await db.prepare(`SELECT role_code, permission_code, allowed FROM role_permissions WHERE tenant_id = ?`).bind(ctx.auth!.tenantId).all()).results,
    });
  }
  if (path === '/api/permissions/matrix' && method === 'PUT') {
    const err = requireWorkerDoctor(ctx);
    if (err) return err;
    const d = await readJsonBody<{ roleCode?: string; permissionCode?: string; allowed?: boolean }>(request);
    if ((d?.roleCode !== 'SECRETARY' && d?.roleCode !== 'ADMINISTRATOR') || !d?.permissionCode) return jsonResponse({ error: 'Invalide' }, 400);
    await db.prepare(`INSERT INTO role_permissions (tenant_id, role_code, permission_code, allowed, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (tenant_id, role_code, permission_code) DO UPDATE SET allowed = excluded.allowed, updated_at = excluded.updated_at`).bind(ctx.auth!.tenantId, d.roleCode, d.permissionCode, d.allowed ? 1 : 0, new Date().toISOString()).run();
    return jsonResponse({ ok: true });
  }

  // ---------------- SETTINGS, NOTIFICATIONS, SESSIONS, AUDIT ----------------
  if (path === '/api/settings' && method === 'GET') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    return jsonResponse({ clinic: await db.prepare(`SELECT * FROM clinics WHERE id = ? AND tenant_id = ?`).bind(ctx.auth!.clinicId, ctx.auth!.tenantId).first() });
  }
  if (path === '/api/settings' && method === 'PUT') {
    const err = requireWorkerPerm(ctx, 'settings:manage');
    if (err) return err;
    const d = (await readJsonBody<Record<string, unknown>>(request)) || {};
    const existing = (await db.prepare(`SELECT * FROM clinics WHERE id = ? AND tenant_id = ?`).bind(ctx.auth!.clinicId, ctx.auth!.tenantId).first<Record<string, unknown>>()) || {};
    await db.prepare(`UPDATE clinics SET name = ?, specialty = ?, address = ?, city = ?, phone = ?, email = ?, inpe = ?, ice = ?, order_number = ?, consultation_duration_min = ?, default_consultation_fee_centimes = ?, followup_fee_centimes = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).bind(d.name ?? existing.name, d.specialty ?? existing.specialty, d.address ?? existing.address, d.city ?? existing.city, d.phone ?? existing.phone, d.email ?? existing.email, d.inpe ?? existing.inpe, d.ice ?? existing.ice, d.orderNumber ?? existing.order_number, d.consultationDurationMin ?? existing.consultation_duration_min, d.defaultConsultationFeeCentimes ?? existing.default_consultation_fee_centimes, d.followupFeeCentimes ?? existing.followup_fee_centimes, new Date().toISOString(), ctx.auth!.clinicId, ctx.auth!.tenantId).run();
    return jsonResponse({ clinic: await db.prepare(`SELECT * FROM clinics WHERE id = ?`).bind(ctx.auth!.clinicId).first() });
  }
  if (path === '/api/notifications' && method === 'GET') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    return jsonResponse({ items: (await db.prepare(`SELECT * FROM notifications WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 60`).bind(ctx.auth!.tenantId).all()).results });
  }
  if (path === '/api/notifications/read-all' && method === 'POST') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    await db.prepare(`UPDATE notifications SET is_read = 1 WHERE tenant_id = ?`).bind(ctx.auth!.tenantId).run();
    return jsonResponse({ ok: true });
  }
  if (path === '/api/sessions' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'audit:read');
    if (err) return err;
    return jsonResponse({ items: (await db.prepare(`SELECT s.id, s.device_label, s.ip_address, s.expires_at, s.revoked_at, s.created_at, u.full_name, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.tenant_id = ? ORDER BY s.created_at DESC LIMIT 50`).bind(ctx.auth!.tenantId).all()).results });
  }
  params = matchRoute(path, '/api/sessions/:id/revoke');
  if (params && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'audit:read');
    if (err) return err;
    await db.prepare(`UPDATE sessions SET revoked_at = ? WHERE id = ? AND tenant_id = ?`).bind(new Date().toISOString(), params.id, ctx.auth!.tenantId).run();
    return jsonResponse({ ok: true });
  }
  if (path === '/api/audit' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'audit:read');
    if (err) return err;
    return jsonResponse({ items: (await db.prepare(`SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200`).bind(ctx.auth!.tenantId).all()).results });
  }

  // ---------------- SYNC ----------------
  if (path === '/api/sync/push' && method === 'POST') {
    const err = requireWorkerAuth(ctx);
    if (err) return err;
    const body = await readJsonBody<{ deviceId?: string; events?: Array<{ idempotencyKey: string; entityType: string; entityId: string; operation: string; clientRevision: number; payload: Record<string, unknown> }> }>(request);
    if (!Array.isArray(body?.events)) return jsonResponse({ error: 'Lot invalide' }, 400);
    const results = [];
    const now = new Date().toISOString();
    for (const ev of body.events) {
      const prior = await db.prepare(`SELECT status, server_revision FROM sync_events WHERE idempotency_key = ?`).bind(ev.idempotencyKey).first<{ status: string; server_revision: number }>();
      if (prior) {
        results.push({ idempotencyKey: ev.idempotencyKey, status: prior.status, serverRevision: prior.server_revision });
        continue;
      }
      await db.prepare(`INSERT INTO sync_events (id, tenant_id, idempotency_key, device_id, user_id, entity_type, entity_id, operation, client_revision, server_revision, status, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?)`).bind(crypto.randomUUID(), ctx.auth!.tenantId, ev.idempotencyKey, body.deviceId || 'web-pwa', ctx.auth!.userId, ev.entityType, ev.entityId, ev.operation, ev.clientRevision || 1, ev.clientRevision || 1, JSON.stringify(ev.payload || {}), now).run();
      results.push({ idempotencyKey: ev.idempotencyKey, status: 'applied', serverRevision: ev.clientRevision || 1 });
    }
    return jsonResponse({ results, serverTime: now });
  }

  // ---------------- BACKUPS (R2 + Web Crypto AES-256-GCM) ----------------
  if (path === '/api/backups' && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'backup:manage');
    if (err) return err;
    return jsonResponse({ items: (await db.prepare(`SELECT * FROM backup_records WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`).bind(ctx.auth!.tenantId).all()).results });
  }
  if (path === '/api/backups' && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'backup:manage');
    if (err) return err;
    const tenantId = ctx.auth!.tenantId;
    const tables = ['clinics', 'patients', 'appointments', 'consultations', 'prescriptions', 'invoices', 'payments', 'expenses', 'inventory'];
    const data: Record<string, unknown[]> = {};
    const counts: Record<string, number> = {};
    for (const t of tables) {
      const { results } = await db.prepare(`SELECT * FROM ${t} WHERE tenant_id = ?`).bind(tenantId).all();
      data[t] = results;
      counts[t] = results.length;
    }
    let payload: Uint8Array = new TextEncoder().encode(JSON.stringify({ app: 'Dr Eyame Reda', tenantId, createdAt: new Date().toISOString(), data }));
    let encrypted = 0;
    if (env.BACKUP_ENCRYPTION_KEY && env.BACKUP_ENCRYPTION_KEY.length >= 16) {
      payload = await encryptAesGcm(payload, env.BACKUP_ENCRYPTION_KEY);
      encrypted = 1;
    }
    const checksum = await sha256Hex(payload);
    const storageKey = `backup-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${encrypted ? '.enc' : '.json'}`;
    await env.DOCUMENTS_BUCKET.put(storageKey, payload, { httpMetadata: { contentType: 'application/octet-stream' } });
    const id = crypto.randomUUID();
    const label = `Sauvegarde ${getCasablancaToday()}`;
    await db.prepare(`INSERT INTO backup_records (id, tenant_id, created_by, label, storage_key, size_bytes, checksum_sha256, encrypted, record_counts_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, tenantId, ctx.auth!.userId, label, storageKey, payload.byteLength, checksum, encrypted, JSON.stringify(counts), new Date().toISOString()).run();
    await logWorkerAudit(ctx, 'BACKUP_CREATED', 'backup', id);
    return jsonResponse(await db.prepare(`SELECT * FROM backup_records WHERE id = ?`).bind(id).first(), 201);
  }
  params = matchRoute(path, '/api/backups/:id/verify');
  if (params && method === 'POST') {
    const err = requireWorkerPerm(ctx, 'backup:manage');
    if (err) return err;
    const rec = await db.prepare(`SELECT storage_key, checksum_sha256 FROM backup_records WHERE id = ? AND tenant_id = ?`).bind(params.id, ctx.auth!.tenantId).first<{ storage_key: string; checksum_sha256: string }>();
    if (!rec) return jsonResponse({ error: 'Introuvable' }, 404);
    const obj = await env.DOCUMENTS_BUCKET.get(rec.storage_key);
    if (!obj) return jsonResponse({ valid: false }, 404);
    const actual = await sha256Hex(new Uint8Array(await obj.arrayBuffer()));
    return jsonResponse({ valid: actual === rec.checksum_sha256, expected: rec.checksum_sha256, actual });
  }
  params = matchRoute(path, '/api/backups/:id/download');
  if (params && method === 'GET') {
    const err = requireWorkerPerm(ctx, 'backup:manage');
    if (err) return err;
    const rec = await db.prepare(`SELECT storage_key FROM backup_records WHERE id = ? AND tenant_id = ?`).bind(params.id, ctx.auth!.tenantId).first<{ storage_key: string }>();
    if (!rec) return jsonResponse({ error: 'Introuvable' }, 404);
    const obj = await env.DOCUMENTS_BUCKET.get(rec.storage_key);
    if (!obj) return jsonResponse({ error: 'Introuvable' }, 404);
    return new Response(obj.body, { headers: { ...SECURITY_HEADERS, 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${rec.storage_key}"` } });
  }

  return null;
}
