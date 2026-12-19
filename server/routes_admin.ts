import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  hashPassword,
  logAudit,
  requireAuth,
  requireDoctorOnly,
  requirePermission,
} from './auth.ts';
import { BACKUP_STORAGE_ROOT, db, DEFAULT_CLINIC_ID, DOCUMENT_STORAGE_ROOT, nextSequence } from './db.ts';
import { getCasablancaMonthPrefix, getCasablancaToday, resolveSafeStoragePath, sanitizeCsvCell } from './utils.ts';

const ALLOWED_UPLOAD_MIME = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
]);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

export function registerAdminRoutes(app: Express) {
  // ---------------- DOCUMENTS (R2-compatible private storage) ----------------
  app.get('/api/documents', requireAuth, requirePermission('documents:manage'), (req: Request, res: Response) => {
    const canClinical = req.auth!.permissions.includes('clinical:read');
    const patientId = String(req.query.patientId || '');
    const where = ['d.tenant_id = ?'];
    const params: unknown[] = [req.auth!.tenantId];
    if (!canClinical) where.push('d.is_confidential = 0');
    if (patientId) {
      where.push('d.patient_id = ?');
      params.push(patientId);
    }
    const items = db
      .prepare(
        `SELECT d.*, p.first_name, p.last_name, p.patient_number
         FROM documents d
         LEFT JOIN patients p ON p.id = d.patient_id
         WHERE ${where.join(' AND ')}
         ORDER BY d.created_at DESC
         LIMIT 150`
      )
      .all(...params);
    res.json({ items });
  });

  app.post('/api/documents', requireAuth, requirePermission('documents:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      patientId: z.string().max(80).optional().nullable(),
      docType: z.enum([
        'certificate',
        'referral',
        'lab_request',
        'radiology_request',
        'report',
        'consultation_summary',
        'admin_certificate',
        'attachment',
        'other',
      ]),
      title: z.string().min(1).max(200),
      language: z.enum(['fr', 'ar', 'en']).default('fr'),
      bodyContent: z.string().max(20000).default(''),
      status: z.enum(['draft', 'finalized']).default('draft'),
      isConfidential: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Document invalide' });
      return;
    }
    const d = parsed.data;
    if (d.status === 'finalized' && d.isConfidential && req.auth!.roleCode !== 'DOCTOR') {
      res.status(403).json({ error: 'Seul le médecin peut finaliser un document médical confidentiel.' });
      return;
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO documents (id, tenant_id, clinic_id, patient_id, doc_type, title, language, body_content, status, is_confidential, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      req.auth!.tenantId,
      req.auth!.clinicId,
      d.patientId || null,
      d.docType,
      d.title,
      d.language,
      d.bodyContent,
      d.status,
      d.isConfidential ? 1 : 0,
      req.auth!.userId,
      now,
      now
    );
    logAudit(req, 'DOCUMENT_CREATED', 'document', id, { docType: d.docType });
    res.status(201).json(db.prepare('SELECT * FROM documents WHERE id = ?').get(id));
  });

  app.post('/api/documents/upload', requireAuth, requirePermission('documents:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      patientId: z.string().max(80).optional().nullable(),
      docType: z.enum(['attachment', 'lab_request', 'radiology_request', 'report', 'certificate', 'other']).default('attachment'),
      title: z.string().min(1).max(200),
      filename: z.string().min(1).max(200),
      mimeType: z.string().min(3).max(100),
      base64Content: z.string().min(4),
      isConfidential: z.boolean().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Fichier invalide' });
      return;
    }
    if (!ALLOWED_UPLOAD_MIME.has(parsed.data.mimeType)) {
      res.status(415).json({ error: 'Type de fichier non autorisé (PDF, JPG, PNG, WEBP, TXT uniquement).' });
      return;
    }
    const buffer = Buffer.from(parsed.data.base64Content, 'base64');
    if (buffer.length > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: 'Fichier trop volumineux (limite : 10 Mo).' });
      return;
    }

    const safeExt = path.extname(path.basename(parsed.data.filename)).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.bin';
    const storageKey = `${crypto.randomUUID()}${safeExt}`;
    const fullPath = resolveSafeStoragePath(DOCUMENT_STORAGE_ROOT, storageKey);
    if (!fullPath) {
      res.status(400).json({ error: 'Chemin de stockage invalide' });
      return;
    }
    fs.writeFileSync(fullPath, buffer);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO documents (
        id, tenant_id, clinic_id, patient_id, doc_type, title, language, body_content,
        storage_key, original_filename, mime_type, size_bytes, status, is_confidential, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'fr', '', ?, ?, ?, ?, 'finalized', ?, ?, ?, ?)`
    ).run(
      id,
      req.auth!.tenantId,
      req.auth!.clinicId,
      parsed.data.patientId || null,
      parsed.data.docType,
      parsed.data.title,
      storageKey,
      path.basename(parsed.data.filename),
      parsed.data.mimeType,
      buffer.length,
      parsed.data.isConfidential ? 1 : 0,
      req.auth!.userId,
      now,
      now
    );

    logAudit(req, 'DOCUMENT_UPLOADED', 'document', id, { size: buffer.length, mimeType: parsed.data.mimeType });
    res.status(201).json(db.prepare('SELECT * FROM documents WHERE id = ?').get(id));
  });

  app.get('/api/documents/:id/download', requireAuth, requirePermission('documents:manage'), (req: Request, res: Response) => {
    const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND tenant_id = ?').get(req.params.id, req.auth!.tenantId) as
      | {
          id: string;
          storage_key: string | null;
          original_filename: string | null;
          mime_type: string | null;
          is_confidential: number;
        }
      | undefined;
    if (!doc || !doc.storage_key) {
      res.status(404).json({ error: 'Fichier introuvable' });
      return;
    }
    if (doc.is_confidential === 1 && !req.auth!.permissions.includes('clinical:read')) {
      res.status(403).json({ error: 'Document médical confidentiel réservé au médecin.' });
      return;
    }
    const fullPath = resolveSafeStoragePath(DOCUMENT_STORAGE_ROOT, doc.storage_key);
    if (!fullPath || !fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Fichier absent du stockage privé' });
      return;
    }
    logAudit(req, 'DOCUMENT_DOWNLOADED', 'document', doc.id);
    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.original_filename || 'document')}"`);
    res.sendFile(fullPath);
  });

  // ---------------- INVOICES & PAYMENTS (Integer centimes) ----------------
  app.get('/api/invoices', requireAuth, requirePermission('invoices:manage'), (req: Request, res: Response) => {
    const status = String(req.query.status || '');
    const where = ['i.tenant_id = ?'];
    const params: unknown[] = [req.auth!.tenantId];
    if (status && status !== 'all') {
      where.push('i.status = ?');
      params.push(status);
    }
    const rows = db
      .prepare(
        `SELECT i.*, p.first_name, p.last_name, p.patient_number
         FROM invoices i
         JOIN patients p ON p.id = i.patient_id
         WHERE ${where.join(' AND ')}
         ORDER BY i.issue_date DESC, i.created_at DESC
         LIMIT 200`
      )
      .all(...params) as Array<Record<string, unknown>>;

    const enriched = rows.map((inv) => ({
      ...inv,
      items: db.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ?`).all(String(inv.id)),
      payments: db.prepare(`SELECT * FROM payments WHERE invoice_id = ? ORDER BY paid_at DESC`).all(String(inv.id)),
    }));
    res.json({ items: enriched });
  });

  app.post('/api/invoices', requireAuth, requirePermission('invoices:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      patientId: z.string().min(4).max(80),
      consultationId: z.string().max(80).optional().nullable(),
      issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      serviceLabel: z.string().min(1).max(200).default('Consultation médicale'),
      description: z.string().max(500).optional().default(''),
      discountCentimes: z.number().int().min(0).default(0),
      insuranceType: z.enum(['NONE', 'AMO', 'CNSS', 'CNOPS', 'PRIVATE', 'MUTUAL']).optional().default('NONE'),
      items: z
        .array(
          z.object({
            label: z.string().min(1).max(200),
            quantity: z.number().int().min(1).max(100),
            unitPriceCentimes: z.number().int().min(0),
          })
        )
        .min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Facture invalide', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    const subtotalCentimes = d.items.reduce((acc, item) => acc + item.quantity * item.unitPriceCentimes, 0);
    const discountCentimes = Math.min(subtotalCentimes, d.discountCentimes);
    const totalCentimes = subtotalCentimes - discountCentimes;

    const tenantId = req.auth!.tenantId;
    const id = crypto.randomUUID();
    const invoiceNumber = nextSequence('invoices', 'FAC', tenantId);
    const now = new Date().toISOString();

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO invoices (
          id, tenant_id, clinic_id, patient_id, consultation_id, invoice_number, issue_date,
          service_label, description, subtotal_centimes, discount_centimes, total_centimes,
          paid_centimes, balance_centimes, status, insurance_type, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        tenantId,
        req.auth!.clinicId,
        d.patientId,
        d.consultationId || null,
        invoiceNumber,
        d.issueDate || getCasablancaToday(),
        d.serviceLabel,
        d.description,
        subtotalCentimes,
        discountCentimes,
        totalCentimes,
        totalCentimes,
        totalCentimes === 0 ? 'paid' : 'unpaid',
        d.insuranceType,
        req.auth!.userId,
        now,
        now
      );

      const stmt = db.prepare(
        `INSERT INTO invoice_items (id, tenant_id, invoice_id, label, quantity, unit_price_centimes, total_centimes)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const item of d.items) {
        stmt.run(crypto.randomUUID(), tenantId, id, item.label, item.quantity, item.unitPriceCentimes, item.quantity * item.unitPriceCentimes);
      }
    });
    tx();

    logAudit(req, 'INVOICE_CREATED', 'invoice', id, { invoiceNumber, totalCentimes });
    res.status(201).json(db.prepare('SELECT * FROM invoices WHERE id = ?').get(id));
  });

  app.get('/api/payments', requireAuth, requirePermission('invoices:manage'), (req: Request, res: Response) => {
    const items = db
      .prepare(
        `SELECT pay.*, i.invoice_number, p.first_name, p.last_name, p.patient_number
         FROM payments pay
         JOIN invoices i ON i.id = pay.invoice_id
         JOIN patients p ON p.id = pay.patient_id
         WHERE pay.tenant_id = ?
         ORDER BY pay.paid_at DESC
         LIMIT 200`
      )
      .all(req.auth!.tenantId);
    res.json({ items });
  });

  app.post('/api/payments', requireAuth, requirePermission('invoices:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      invoiceId: z.string().min(4).max(80),
      amountCentimes: z.number().int().min(1),
      method: z.enum(['cash', 'card', 'transfer', 'check', 'other']),
      reference: z.string().max(120).optional().default(''),
      notes: z.string().max(500).optional().default(''),
      paidAt: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Paiement invalide' });
      return;
    }
    const tenantId = req.auth!.tenantId;
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ? AND tenant_id = ?').get(parsed.data.invoiceId, tenantId) as
      | { id: string; patient_id: string; total_centimes: number; paid_centimes: number; balance_centimes: number }
      | undefined;
    if (!inv) {
      res.status(404).json({ error: 'Facture introuvable' });
      return;
    }
    if (parsed.data.amountCentimes > inv.balance_centimes) {
      res.status(400).json({ error: 'Le montant dépasse le solde restant dû.' });
      return;
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const paidAt = parsed.data.paidAt || now;
    const nextPaid = inv.paid_centimes + parsed.data.amountCentimes;
    const nextBalance = inv.total_centimes - nextPaid;
    const nextStatus = nextBalance === 0 ? 'paid' : 'partial';

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO payments (id, tenant_id, invoice_id, patient_id, amount_centimes, method, reference, notes, paid_at, recorded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, tenantId, inv.id, inv.patient_id, parsed.data.amountCentimes, parsed.data.method, parsed.data.reference, parsed.data.notes, paidAt, req.auth!.userId, now);

      db.prepare(
        `UPDATE invoices SET paid_centimes = ?, balance_centimes = ?, status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`
      ).run(nextPaid, nextBalance, nextStatus, now, inv.id, tenantId);
    });
    tx();

    logAudit(req, 'PAYMENT_RECORDED', 'payment', id, { invoiceId: inv.id, amountCentimes: parsed.data.amountCentimes, method: parsed.data.method });
    res.status(201).json({ id, status: nextStatus, balanceCentimes: nextBalance });
  });

  // ---------------- EXPENSES ----------------
  app.get('/api/expenses', requireAuth, requirePermission('finance:reports'), (req: Request, res: Response) => {
    const items = db
      .prepare(`SELECT * FROM expenses WHERE tenant_id = ? ORDER BY expense_date DESC, created_at DESC LIMIT 200`)
      .all(req.auth!.tenantId);
    res.json({ items });
  });

  app.post('/api/expenses', requireAuth, requirePermission('finance:reports'), (req: Request, res: Response) => {
    const schema = z.object({
      category: z.enum(['rent', 'utilities', 'supplies', 'equipment', 'salaries', 'maintenance', 'taxes', 'other']),
      description: z.string().min(1).max(240),
      amountCentimes: z.number().int().min(1),
      expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      paymentMethod: z.enum(['cash', 'card', 'transfer', 'check', 'other']).default('cash'),
      supplierName: z.string().max(160).optional().default(''),
      notes: z.string().max(500).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dépense invalide' });
      return;
    }
    const id = crypto.randomUUID();
    const d = parsed.data;
    db.prepare(
      `INSERT INTO expenses (id, tenant_id, category, description, amount_centimes, expense_date, payment_method, supplier_name, notes, recorded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.auth!.tenantId, d.category, d.description, d.amountCentimes, d.expenseDate, d.paymentMethod, d.supplierName, d.notes, req.auth!.userId, new Date().toISOString());
    logAudit(req, 'EXPENSE_CREATED', 'expense', id, { amountCentimes: d.amountCentimes, category: d.category });
    res.status(201).json(db.prepare('SELECT * FROM expenses WHERE id = ?').get(id));
  });

  app.delete('/api/expenses/:id', requireAuth, requireDoctorOnly, (req: Request, res: Response) => {
    db.prepare(`DELETE FROM expenses WHERE id = ? AND tenant_id = ?`).run(req.params.id, req.auth!.tenantId);
    logAudit(req, 'EXPENSE_DELETED', 'expense', req.params.id);
    res.json({ ok: true });
  });

  // ---------------- FINANCIAL REPORTS ----------------
  app.get('/api/reports/financial', requireAuth, requirePermission('finance:reports'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const today = getCasablancaToday();
    const monthPrefix = String(req.query.month || getCasablancaMonthPrefix());
    const yearPrefix = monthPrefix.slice(0, 4);

    const dailyRevenue = (db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM payments WHERE tenant_id = ? AND substr(paid_at,1,10) = ?`).get(tenantId, today) as { t: number }).t;
    const monthlyRevenue = (db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM payments WHERE tenant_id = ? AND substr(paid_at,1,7) = ?`).get(tenantId, monthPrefix) as { t: number }).t;
    const annualRevenue = (db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM payments WHERE tenant_id = ? AND substr(paid_at,1,4) = ?`).get(tenantId, yearPrefix) as { t: number }).t;
    const monthlyExpenses = (db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM expenses WHERE tenant_id = ? AND substr(expense_date,1,7) = ?`).get(tenantId, monthPrefix) as { t: number }).t;
    const outstanding = (db.prepare(`SELECT COALESCE(SUM(balance_centimes),0) as t FROM invoices WHERE tenant_id = ? AND status IN ('unpaid','partial')`).get(tenantId) as { t: number }).t;
    const consultationsCount = (db.prepare(`SELECT COUNT(*) as c FROM consultations WHERE tenant_id = ? AND substr(consulted_at,1,7) = ?`).get(tenantId, monthPrefix) as { c: number }).c;

    const byMethod = db
      .prepare(
        `SELECT method, COALESCE(SUM(amount_centimes),0) as total_centimes, COUNT(*) as count
         FROM payments WHERE tenant_id = ? AND substr(paid_at,1,7) = ?
         GROUP BY method`
      )
      .all(tenantId, monthPrefix);

    const expensesByCategory = db
      .prepare(
        `SELECT category, COALESCE(SUM(amount_centimes),0) as total_centimes, COUNT(*) as count
         FROM expenses WHERE tenant_id = ? AND substr(expense_date,1,7) = ?
         GROUP BY category`
      )
      .all(tenantId, monthPrefix);

    // 12-month series for chart
    const monthlySeries: Array<{ month: string; revenueMad: number; expensesMad: number }> = [];
    for (let m = 1; m <= 12; m++) {
      const mKey = `${yearPrefix}-${String(m).padStart(2, '0')}`;
      const rev = (db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM payments WHERE tenant_id = ? AND substr(paid_at,1,7) = ?`).get(tenantId, mKey) as { t: number }).t;
      const exp = (db.prepare(`SELECT COALESCE(SUM(amount_centimes),0) as t FROM expenses WHERE tenant_id = ? AND substr(expense_date,1,7) = ?`).get(tenantId, mKey) as { t: number }).t;
      monthlySeries.push({ month: mKey, revenueMad: rev / 100, expensesMad: exp / 100 });
    }

    res.json({
      month: monthPrefix,
      dailyRevenueCentimes: dailyRevenue,
      monthlyRevenueCentimes: monthlyRevenue,
      annualRevenueCentimes: annualRevenue,
      monthlyExpensesCentimes: monthlyExpenses,
      netMonthlyCentimes: monthlyRevenue - monthlyExpenses,
      outstandingCentimes: outstanding,
      consultationsCount,
      byMethod,
      expensesByCategory,
      monthlySeries,
    });
  });

  app.get('/api/reports/financial/csv', requireAuth, requirePermission('finance:reports'), (req: Request, res: Response) => {
    const monthPrefix = String(req.query.month || getCasablancaMonthPrefix());
    const rows = db
      .prepare(
        `SELECT pay.paid_at, i.invoice_number, p.first_name || ' ' || p.last_name as patient_name, pay.method, pay.amount_centimes
         FROM payments pay
         JOIN invoices i ON i.id = pay.invoice_id
         JOIN patients p ON p.id = pay.patient_id
         WHERE pay.tenant_id = ? AND substr(pay.paid_at, 1, 7) = ?
         ORDER BY pay.paid_at ASC`
      )
      .all(req.auth!.tenantId, monthPrefix) as Array<Record<string, unknown>>;
    const header = ['Date', 'Facture', 'Patient', 'Mode', 'Montant (MAD)'].map(sanitizeCsvCell).join(',');
    const lines = rows.map((r) => [r.paid_at, r.invoice_number, r.patient_name, r.method, (Number(r.amount_centimes) / 100).toFixed(2)].map(sanitizeCsvCell).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="rapport_financier_${monthPrefix}.csv"`);
    res.send([header, ...lines].join('\n'));
  });

  // ---------------- INVENTORY & SUPPLIERS ----------------
  app.get('/api/inventory', requireAuth, requirePermission('inventory:manage'), (req: Request, res: Response) => {
    const items = db.prepare(`SELECT * FROM inventory WHERE tenant_id = ? ORDER BY name ASC`).all(req.auth!.tenantId);
    res.json({ items });
  });

  app.post('/api/inventory', requireAuth, requirePermission('inventory:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      name: z.string().min(1).max(160),
      category: z.enum(['consumable', 'medication', 'equipment', 'stationery']).default('consumable'),
      sku: z.string().max(60).optional().default(''),
      quantity: z.number().int().min(0).default(0),
      minThreshold: z.number().int().min(0).default(5),
      unit: z.string().max(40).default('unité'),
      unitCostCentimes: z.number().int().min(0).default(0),
      expiryDate: z.string().max(20).optional().default(''),
      supplierName: z.string().max(160).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Article invalide' });
      return;
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const d = parsed.data;
    db.prepare(
      `INSERT INTO inventory (id, tenant_id, name, category, sku, quantity, min_threshold, unit, unit_cost_centimes, expiry_date, supplier_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.auth!.tenantId, d.name, d.category, d.sku, d.quantity, d.minThreshold, d.unit, d.unitCostCentimes, d.expiryDate, d.supplierName, now, now);
    res.status(201).json(db.prepare('SELECT * FROM inventory WHERE id = ?').get(id));
  });

  app.put('/api/inventory/:id', requireAuth, requirePermission('inventory:manage'), (req: Request, res: Response) => {
    const schema = z.object({ quantity: z.number().int().min(0), minThreshold: z.number().int().min(0).optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Quantité invalide' });
      return;
    }
    db.prepare(`UPDATE inventory SET quantity = ?, min_threshold = COALESCE(?, min_threshold), updated_at = ? WHERE id = ? AND tenant_id = ?`).run(
      parsed.data.quantity,
      parsed.data.minThreshold ?? null,
      new Date().toISOString(),
      req.params.id,
      req.auth!.tenantId
    );
    res.json(db.prepare('SELECT * FROM inventory WHERE id = ?').get(req.params.id));
  });

  app.delete('/api/inventory/:id', requireAuth, requirePermission('inventory:manage'), (req: Request, res: Response) => {
    db.prepare(`DELETE FROM inventory WHERE id = ? AND tenant_id = ?`).run(req.params.id, req.auth!.tenantId);
    res.json({ ok: true });
  });

  // ---------------- INSURANCE CLAIMS (AMO / CNSS / CNOPS / Private) ----------------
  app.get('/api/insurance-claims', requireAuth, requirePermission('invoices:manage'), (req: Request, res: Response) => {
    const items = db
      .prepare(
        `SELECT c.*, p.first_name, p.last_name, p.patient_number
         FROM insurance_claims c
         JOIN patients p ON p.id = c.patient_id
         WHERE c.tenant_id = ?
         ORDER BY c.submitted_date DESC`
      )
      .all(req.auth!.tenantId);
    res.json({ items });
  });

  app.post('/api/insurance-claims', requireAuth, requirePermission('invoices:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      patientId: z.string().min(4),
      invoiceId: z.string().max(80).optional().nullable(),
      scheme: z.enum(['AMO', 'CNSS', 'CNOPS', 'PRIVATE', 'MUTUAL']),
      memberNumber: z.string().max(80).optional().default(''),
      claimReference: z.string().max(80).optional().default(''),
      claimedCentimes: z.number().int().min(0),
      notes: z.string().max(500).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dossier assurance invalide' });
      return;
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const d = parsed.data;
    db.prepare(
      `INSERT INTO insurance_claims (id, tenant_id, patient_id, invoice_id, scheme, member_number, claim_reference, submitted_date, claimed_centimes, reimbursed_centimes, status, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'draft', ?, ?, ?)`
    ).run(id, req.auth!.tenantId, d.patientId, d.invoiceId || null, d.scheme, d.memberNumber, d.claimReference, getCasablancaToday(), d.claimedCentimes, d.notes, now, now);
    res.status(201).json(db.prepare('SELECT * FROM insurance_claims WHERE id = ?').get(id));
  });

  app.put('/api/insurance-claims/:id', requireAuth, requirePermission('invoices:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      status: z.enum(['draft', 'submitted', 'reimbursed', 'rejected']),
      reimbursedCentimes: z.number().int().min(0).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Mise à jour invalide' });
      return;
    }
    db.prepare(
      `UPDATE insurance_claims SET status = ?, reimbursed_centimes = COALESCE(?, reimbursed_centimes), updated_at = ? WHERE id = ? AND tenant_id = ?`
    ).run(parsed.data.status, parsed.data.reimbursedCentimes ?? null, new Date().toISOString(), req.params.id, req.auth!.tenantId);
    res.json(db.prepare('SELECT * FROM insurance_claims WHERE id = ?').get(req.params.id));
  });

  // ---------------- STAFF & PERMISSIONS ----------------
  app.get('/api/staff', requireAuth, requirePermission('staff:manage'), (req: Request, res: Response) => {
    const items = db
      .prepare(
        `SELECT u.id, u.username, u.email, u.full_name, u.title, u.phone, u.status, u.language, u.last_login_at, u.created_at, ur.role_code
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         WHERE u.tenant_id = ?
         ORDER BY u.created_at ASC`
      )
      .all(req.auth!.tenantId);
    res.json({ items });
  });

  app.post('/api/staff', requireAuth, requirePermission('staff:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      fullName: z.string().min(2).max(120),
      username: z.string().min(3).max(60).regex(/^[a-zA-Z0-9._-]+$/),
      email: z.string().email().max(120),
      title: z.string().max(120).optional().default(''),
      phone: z.string().max(40).optional().default(''),
      roleCode: z.enum(['DOCTOR', 'SECRETARY', 'ADMINISTRATOR']),
      password: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Informations utilisateur invalides (mot de passe min. 8 caractères).' });
      return;
    }
    const d = parsed.data;
    const exists = db
      .prepare(`SELECT id FROM users WHERE tenant_id = ? AND (lower(username) = ? OR lower(email) = ?)`)
      .get(req.auth!.tenantId, d.username.toLowerCase(), d.email.toLowerCase());
    if (exists) {
      res.status(409).json({ error: 'Cet identifiant ou email existe déjà.' });
      return;
    }
    const { hash, salt } = hashPassword(d.password);
    const userId = crypto.randomUUID();
    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO users (id, tenant_id, clinic_id, username, email, full_name, title, phone, password_hash, password_salt, language, theme, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fr', 'light', 'active', ?, ?)`
      ).run(userId, req.auth!.tenantId, req.auth!.clinicId, d.username.toLowerCase(), d.email.toLowerCase(), d.fullName, d.title, d.phone, hash, salt, now, now);
      db.prepare(`INSERT INTO user_roles (user_id, role_code, assigned_at) VALUES (?, ?, ?)`).run(userId, d.roleCode, now);
    });
    tx();
    logAudit(req, 'STAFF_CREATED', 'user', userId, { username: d.username, roleCode: d.roleCode });
    res.status(201).json({ id: userId, username: d.username, email: d.email, full_name: d.fullName, role_code: d.roleCode, status: 'active' });
  });

  app.put('/api/staff/:id', requireAuth, requirePermission('staff:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      status: z.enum(['active', 'inactive']).optional(),
      newPassword: z.string().min(8).max(128).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Mise à jour invalide' });
      return;
    }
    const now = new Date().toISOString();
    if (parsed.data.status) {
      if (req.params.id === req.auth!.userId && parsed.data.status === 'inactive') {
        res.status(400).json({ error: 'Vous ne pouvez pas désactiver votre propre compte.' });
        return;
      }
      db.prepare(`UPDATE users SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(
        parsed.data.status,
        now,
        req.params.id,
        req.auth!.tenantId
      );
      if (parsed.data.status === 'inactive') {
        db.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND tenant_id = ?`).run(now, req.params.id, req.auth!.tenantId);
      }
    }
    if (parsed.data.newPassword) {
      const { hash, salt } = hashPassword(parsed.data.newPassword);
      db.prepare(`UPDATE users SET password_hash = ?, password_salt = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ? AND tenant_id = ?`).run(
        hash,
        salt,
        now,
        req.params.id,
        req.auth!.tenantId
      );
    }
    logAudit(req, 'STAFF_UPDATED', 'user', req.params.id);
    res.json({ ok: true });
  });

  app.get('/api/permissions/matrix', requireAuth, requirePermission('staff:manage'), (req: Request, res: Response) => {
    const permissions = db.prepare(`SELECT * FROM permissions ORDER BY category, code`).all();
    const matrixRows = db
      .prepare(`SELECT role_code, permission_code, allowed FROM role_permissions WHERE tenant_id = ?`)
      .all(req.auth!.tenantId);
    res.json({ permissions, matrix: matrixRows });
  });

  app.put('/api/permissions/matrix', requireAuth, requireDoctorOnly, (req: Request, res: Response) => {
    const schema = z.object({
      roleCode: z.enum(['SECRETARY', 'ADMINISTRATOR']),
      permissionCode: z.string().min(3).max(80),
      allowed: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Modification de permission invalide' });
      return;
    }
    db.prepare(
      `INSERT INTO role_permissions (tenant_id, role_code, permission_code, allowed, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, role_code, permission_code)
       DO UPDATE SET allowed = excluded.allowed, updated_at = excluded.updated_at`
    ).run(req.auth!.tenantId, parsed.data.roleCode, parsed.data.permissionCode, parsed.data.allowed ? 1 : 0, new Date().toISOString());
    logAudit(req, 'PERMISSION_UPDATED', 'role_permission', `${parsed.data.roleCode}:${parsed.data.permissionCode}`, { allowed: parsed.data.allowed });
    res.json({ ok: true });
  });

  app.get('/api/sessions', requireAuth, requirePermission('audit:read'), (req: Request, res: Response) => {
    const items = db
      .prepare(
        `SELECT s.id, s.device_label, s.ip_address, s.expires_at, s.revoked_at, s.created_at, u.full_name, u.username
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.tenant_id = ?
         ORDER BY s.created_at DESC LIMIT 50`
      )
      .all(req.auth!.tenantId);
    res.json({ items });
  });

  app.post('/api/sessions/:id/revoke', requireAuth, requirePermission('audit:read'), (req: Request, res: Response) => {
    db.prepare(`UPDATE sessions SET revoked_at = ? WHERE id = ? AND tenant_id = ?`).run(new Date().toISOString(), req.params.id, req.auth!.tenantId);
    logAudit(req, 'SESSION_REVOKED', 'session', req.params.id);
    res.json({ ok: true });
  });

  // ---------------- SETTINGS ----------------
  app.get('/api/settings', requireAuth, (req: Request, res: Response) => {
    const clinic = db.prepare(`SELECT * FROM clinics WHERE id = ? AND tenant_id = ?`).get(req.auth!.clinicId, req.auth!.tenantId);
    res.json({ clinic });
  });

  app.put('/api/settings', requireAuth, requirePermission('settings:manage'), (req: Request, res: Response) => {
    const schema = z.object({
      name: z.string().min(2).max(160).optional(),
      specialty: z.string().max(120).optional(),
      address: z.string().max(300).optional(),
      city: z.string().max(100).optional(),
      phone: z.string().max(40).optional(),
      email: z.string().max(120).optional(),
      inpe: z.string().max(60).optional(),
      ice: z.string().max(60).optional(),
      orderNumber: z.string().max(60).optional(),
      defaultLanguage: z.enum(['fr', 'ar', 'en']).optional(),
      consultationDurationMin: z.number().int().min(5).max(120).optional(),
      defaultConsultationFeeCentimes: z.number().int().min(0).optional(),
      followupFeeCentimes: z.number().int().min(0).optional(),
      certificateFeeCentimes: z.number().int().min(0).optional(),
      openingHoursJson: z.string().max(4000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Paramètres invalides' });
      return;
    }
    const existing = db.prepare(`SELECT * FROM clinics WHERE id = ? AND tenant_id = ?`).get(req.auth!.clinicId, req.auth!.tenantId) as Record<string, unknown>;
    const d = parsed.data;
    db.prepare(
      `UPDATE clinics SET
        name = ?, specialty = ?, address = ?, city = ?, phone = ?, email = ?,
        inpe = ?, ice = ?, order_number = ?, default_language = ?,
        consultation_duration_min = ?, default_consultation_fee_centimes = ?,
        followup_fee_centimes = ?, certificate_fee_centimes = ?,
        opening_hours_json = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`
    ).run(
      d.name ?? existing.name,
      d.specialty ?? existing.specialty,
      d.address ?? existing.address,
      d.city ?? existing.city,
      d.phone ?? existing.phone,
      d.email ?? existing.email,
      d.inpe ?? existing.inpe,
      d.ice ?? existing.ice,
      d.orderNumber ?? existing.order_number,
      d.defaultLanguage ?? existing.default_language,
      d.consultationDurationMin ?? existing.consultation_duration_min,
      d.defaultConsultationFeeCentimes ?? existing.default_consultation_fee_centimes,
      d.followupFeeCentimes ?? existing.followup_fee_centimes,
      d.certificateFeeCentimes ?? existing.certificate_fee_centimes,
      d.openingHoursJson ?? existing.opening_hours_json,
      new Date().toISOString(),
      req.auth!.clinicId,
      req.auth!.tenantId
    );
    logAudit(req, 'SETTINGS_UPDATED', 'clinic', req.auth!.clinicId);
    res.json({ clinic: db.prepare(`SELECT * FROM clinics WHERE id = ?`).get(req.auth!.clinicId) });
  });

  // ---------------- NOTIFICATIONS ----------------
  app.get('/api/notifications', requireAuth, (req: Request, res: Response) => {
    const items = db
      .prepare(`SELECT * FROM notifications WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 60`)
      .all(req.auth!.tenantId);
    res.json({ items });
  });

  app.post('/api/notifications/:id/read', requireAuth, (req: Request, res: Response) => {
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND tenant_id = ?`).run(req.params.id, req.auth!.tenantId);
    res.json({ ok: true });
  });

  app.post('/api/notifications/read-all', requireAuth, (req: Request, res: Response) => {
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE tenant_id = ?`).run(req.auth!.tenantId);
    res.json({ ok: true });
  });

  // ---------------- OFFLINE SYNC ENGINE (idempotent + conflict detection) ----------------
  app.post('/api/sync/push', requireAuth, (req: Request, res: Response) => {
    const schema = z.object({
      deviceId: z.string().max(100).default('web-pwa'),
      events: z
        .array(
          z.object({
            idempotencyKey: z.string().min(6).max(120),
            entityType: z.enum(['patient', 'appointment', 'consultation_draft']),
            entityId: z.string().min(4).max(80),
            operation: z.enum(['create', 'update']),
            clientRevision: z.number().int().min(1).default(1),
            payload: z.record(z.string(), z.unknown()),
          })
        )
        .max(100),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Lot de synchronisation invalide' });
      return;
    }

    const tenantId = req.auth!.tenantId;
    const now = new Date().toISOString();
    const results: Array<{ idempotencyKey: string; status: string; serverRevision?: number; conflict?: unknown }> = [];

    for (const ev of parsed.data.events) {
      const prior = db
        .prepare(`SELECT status, server_revision, conflict_json FROM sync_events WHERE idempotency_key = ?`)
        .get(ev.idempotencyKey) as { status: string; server_revision: number; conflict_json: string | null } | undefined;
      if (prior) {
        results.push({
          idempotencyKey: ev.idempotencyKey,
          status: prior.status,
          serverRevision: prior.server_revision,
          conflict: prior.conflict_json ? JSON.parse(prior.conflict_json) : undefined,
        });
        continue;
      }

      let status: 'applied' | 'conflict' | 'rejected' = 'applied';
      let serverRevision = ev.clientRevision;
      let conflictObj: unknown = null;

      try {
        if (ev.entityType === 'consultation_draft') {
          if (!req.auth!.permissions.includes('clinical:write')) {
            status = 'rejected';
          } else {
            const existing = db.prepare(`SELECT * FROM consultations WHERE id = ? AND tenant_id = ?`).get(ev.entityId, tenantId) as
              | Record<string, unknown>
              | undefined;
            if (existing && (existing.status === 'finalized' || Number(existing.revision) > ev.clientRevision)) {
              status = 'conflict';
              serverRevision = Number(existing.revision);
              conflictObj = { serverRecord: existing, clientPayload: ev.payload, reason: existing.status === 'finalized' ? 'already_finalized' : 'newer_server_revision' };
            } else if (!existing && ev.operation === 'create') {
              db.prepare(
                `INSERT INTO consultations (id, tenant_id, clinic_id, patient_id, doctor_id, consulted_at, reason, symptoms, observations, diagnosis, treatment_plan, medical_notes, status, revision, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?)`
              ).run(
                ev.entityId,
                tenantId,
                req.auth!.clinicId,
                String(ev.payload.patientId || ''),
                req.auth!.userId,
                now,
                String(ev.payload.reason || ''),
                String(ev.payload.symptoms || ''),
                String(ev.payload.observations || ''),
                String(ev.payload.diagnosis || ''),
                String(ev.payload.treatmentPlan || ''),
                String(ev.payload.medicalNotes || ''),
                now,
                now
              );
              serverRevision = 1;
            }
          }
        } else if (ev.entityType === 'appointment') {
          if (!req.auth!.permissions.includes('appointments:manage')) {
            status = 'rejected';
          } else {
            const existing = db.prepare(`SELECT * FROM appointments WHERE id = ? AND tenant_id = ?`).get(ev.entityId, tenantId) as
              | Record<string, unknown>
              | undefined;
            if (existing && Number(existing.revision) > ev.clientRevision) {
              status = 'conflict';
              serverRevision = Number(existing.revision);
              conflictObj = { serverRecord: existing, clientPayload: ev.payload };
            } else if (!existing && ev.operation === 'create') {
              db.prepare(
                `INSERT INTO appointments (id, tenant_id, clinic_id, patient_id, doctor_id, appointment_date, start_time, duration_min, reason, status, revision, created_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 1, ?, ?, ?)`
              ).run(
                ev.entityId,
                tenantId,
                req.auth!.clinicId,
                String(ev.payload.patientId || ''),
                req.auth!.userId,
                String(ev.payload.appointmentDate || getCasablancaToday()),
                String(ev.payload.startTime || '09:00'),
                Number(ev.payload.durationMin || 20),
                String(ev.payload.reason || ''),
                req.auth!.userId,
                now,
                now
              );
              serverRevision = 1;
            }
          }
        }
      } catch {
        status = 'rejected';
      }

      db.prepare(
        `INSERT INTO sync_events (id, tenant_id, idempotency_key, device_id, user_id, entity_type, entity_id, operation, client_revision, server_revision, status, payload_json, conflict_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        tenantId,
        ev.idempotencyKey,
        parsed.data.deviceId,
        req.auth!.userId,
        ev.entityType,
        ev.entityId,
        ev.operation,
        ev.clientRevision,
        serverRevision,
        status,
        JSON.stringify(ev.payload),
        conflictObj ? JSON.stringify(conflictObj) : null,
        now
      );

      results.push({ idempotencyKey: ev.idempotencyKey, status, serverRevision, conflict: conflictObj || undefined });
    }

    logAudit(req, 'SYNC_PUSH', 'sync', parsed.data.deviceId, { count: results.length });
    res.json({ results, serverTime: now });
  });

  app.get('/api/sync/pull', requireAuth, (req: Request, res: Response) => {
    const since = String(req.query.since || '1970-01-01T00:00:00.000Z');
    const tenantId = req.auth!.tenantId;
    const canPatients = req.auth!.permissions.includes('patients:read');
    const canAppts = req.auth!.permissions.includes('appointments:manage');

    const patients = canPatients
      ? db.prepare(`SELECT id, patient_number, first_name, last_name, date_of_birth, gender, phone, city, insurance_type, revision, updated_at FROM patients WHERE tenant_id = ? AND updated_at > ? LIMIT 200`).all(tenantId, since)
      : [];
    const appointments = canAppts
      ? db.prepare(`SELECT id, patient_id, appointment_date, start_time, duration_min, reason, status, revision, updated_at FROM appointments WHERE tenant_id = ? AND updated_at > ? LIMIT 200`).all(tenantId, since)
      : [];
    const conflicts = db
      .prepare(`SELECT * FROM sync_events WHERE tenant_id = ? AND status = 'conflict' ORDER BY created_at DESC LIMIT 20`)
      .all(tenantId);

    res.json({ serverTime: new Date().toISOString(), patients, appointments, conflicts });
  });

  app.get('/api/sync/history', requireAuth, (req: Request, res: Response) => {
    const items = db.prepare(`SELECT * FROM sync_events WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`).all(req.auth!.tenantId);
    res.json({ items });
  });

  app.post('/api/sync/conflicts/:id/resolve', requireAuth, requireDoctorOnly, (req: Request, res: Response) => {
    db.prepare(`UPDATE sync_events SET status = 'applied' WHERE id = ? AND tenant_id = ?`).run(req.params.id, req.auth!.tenantId);
    logAudit(req, 'SYNC_CONFLICT_RESOLVED', 'sync_event', req.params.id);
    res.json({ ok: true });
  });

  // ---------------- BACKUP & RESTORE ----------------
  app.get('/api/backups', requireAuth, requirePermission('backup:manage'), (req: Request, res: Response) => {
    const items = db.prepare(`SELECT * FROM backup_records WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50`).all(req.auth!.tenantId);
    res.json({ items });
  });

  app.post('/api/backups', requireAuth, requirePermission('backup:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const label = String(req.body?.label || `Sauvegarde ${getCasablancaToday()}`).slice(0, 120);
    const tables = [
      'clinics', 'patients', 'patient_contacts', 'patient_allergies', 'patient_conditions',
      'patient_history', 'appointments', 'waiting_queue', 'consultations', 'consultation_amendments',
      'medications', 'prescriptions', 'prescription_items', 'examination_orders', 'examination_results',
      'documents', 'invoices', 'invoice_items', 'payments', 'expenses', 'inventory', 'insurance_claims',
    ];
    const snapshot: Record<string, unknown[]> = {};
    const counts: Record<string, number> = {};
    for (const table of tables) {
      const rows = db.prepare(`SELECT * FROM ${table} WHERE tenant_id = ?`).all(tenantId);
      snapshot[table] = rows;
      counts[table] = rows.length;
    }

    const rawJson = JSON.stringify({
      app: 'Dr Eyame Reda',
      schemaVersion: '1.0',
      tenantId,
      createdAt: new Date().toISOString(),
      data: snapshot,
    });

    // Encrypt backup with AES-256-GCM if BACKUP_ENCRYPTION_KEY is set in server environment
    const encKey = (process.env.BACKUP_ENCRYPTION_KEY || '').trim();
    let content: Buffer = Buffer.from(rawJson, 'utf8');
    let encrypted = 0;
    if (encKey.length >= 16) {
      const key = crypto.createHash('sha256').update(encKey).digest();
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(content), cipher.final()]);
      const tag = cipher.getAuthTag();
      content = Buffer.concat([Buffer.from('ENC1'), iv, tag, ciphertext]);
      encrypted = 1;
    }

    const checksum = crypto.createHash('sha256').update(content).digest('hex');
    const storageKey = `backup-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${encrypted ? '.enc' : '.json'}`;
    const fullPath = resolveSafeStoragePath(BACKUP_STORAGE_ROOT, storageKey);
    if (!fullPath) {
      res.status(500).json({ error: 'Erreur chemin de sauvegarde' });
      return;
    }
    fs.writeFileSync(fullPath, content);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO backup_records (id, tenant_id, created_by, label, storage_key, size_bytes, checksum_sha256, encrypted, record_counts_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, tenantId, req.auth!.userId, label, storageKey, content.length, checksum, encrypted, JSON.stringify(counts), now);

    logAudit(req, 'BACKUP_CREATED', 'backup', id, { label, encrypted: Boolean(encrypted), size: content.length });
    res.status(201).json(db.prepare(`SELECT * FROM backup_records WHERE id = ?`).get(id));
  });

  app.post('/api/backups/:id/verify', requireAuth, requirePermission('backup:manage'), (req: Request, res: Response) => {
    const rec = db.prepare(`SELECT * FROM backup_records WHERE id = ? AND tenant_id = ?`).get(req.params.id, req.auth!.tenantId) as
      | { storage_key: string; checksum_sha256: string }
      | undefined;
    if (!rec) {
      res.status(404).json({ error: 'Sauvegarde introuvable' });
      return;
    }
    const fullPath = resolveSafeStoragePath(BACKUP_STORAGE_ROOT, rec.storage_key);
    if (!fullPath || !fs.existsSync(fullPath)) {
      res.status(404).json({ valid: false, error: 'Fichier de sauvegarde absent' });
      return;
    }
    const actual = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
    res.json({ valid: actual === rec.checksum_sha256, expected: rec.checksum_sha256, actual });
  });

  app.get('/api/backups/:id/download', requireAuth, requirePermission('backup:manage'), (req: Request, res: Response) => {
    const rec = db.prepare(`SELECT * FROM backup_records WHERE id = ? AND tenant_id = ?`).get(req.params.id, req.auth!.tenantId) as
      | { storage_key: string }
      | undefined;
    if (!rec) {
      res.status(404).json({ error: 'Sauvegarde introuvable' });
      return;
    }
    const fullPath = resolveSafeStoragePath(BACKUP_STORAGE_ROOT, rec.storage_key);
    if (!fullPath || !fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Fichier introuvable' });
      return;
    }
    logAudit(req, 'BACKUP_DOWNLOADED', 'backup', req.params.id);
    res.download(fullPath, rec.storage_key);
  });

  // ---------------- AUDIT LOGS & AI STATUS ----------------
  app.get('/api/audit', requireAuth, requirePermission('audit:read'), (req: Request, res: Response) => {
    const items = db
      .prepare(`SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200`)
      .all(req.auth!.tenantId);
    res.json({ items });
  });

  app.get('/api/ai/status', requireAuth, (_req: Request, res: Response) => {
    const configured = false; // Never send confidential Moroccan patient data externally without explicit legal/CNDP review & consent.
    res.json({
      configured,
      status: 'unavailable',
      message:
        'Le module d’assistance IA est désactivé par défaut afin de protéger la confidentialité des données médicales conformément à la loi marocaine 09-08 et aux exigences CNDP. Aucune donnée patient n’est transmise à un fournisseur externe.',
    });
  });

  // Health check
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', app: 'Dr Eyame Reda', timezone: 'Africa/Casablanca' });
  });

  // Silence unused import lint if needed
  void DEFAULT_CLINIC_ID;
  void nextSequence;
}
