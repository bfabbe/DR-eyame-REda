import { Download, Plus, Printer } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { EmptyState, Modal, PageHeader, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiDownloadBlob, apiRequest } from '../lib/api';
import { formatDateCasablanca, formatMAD, parseMadToCentimes, statusLabel, statusTone, todayIsoDate } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { ClinicSettings, PatientRecord, UserSession } from '../types';

interface InvoiceRow {
  id: string;
  invoice_number: string;
  patient_id: string;
  first_name: string;
  last_name: string;
  patient_number: string;
  issue_date: string;
  service_label: string;
  subtotal_centimes: number;
  discount_centimes: number;
  total_centimes: number;
  paid_centimes: number;
  balance_centimes: number;
  status: string;
  insurance_type: string;
  items: Array<{ id: string; label: string; quantity: number; unit_price_centimes: number; total_centimes: number }>;
}

export function InvoicesPage({ user, clinic, lang }: { user: UserSession; clinic: ClinicSettings | null; lang: Lang }) {
  const t = translations[lang];
  const [items, setItems] = useState<InvoiceRow[]>([]);
  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [payTarget, setPayTarget] = useState<InvoiceRow | null>(null);
  const [printInv, setPrintInv] = useState<InvoiceRow | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');
  const [form, setForm] = useState({
    patientId: '',
    serviceLabel: 'Consultation médicale',
    amountMad: String(((clinic?.default_consultation_fee_centimes || 20000) / 100).toFixed(2)),
    discountMad: '0',
    insuranceType: 'NONE',
  });

  const canManage = user.permissions.includes('invoices:manage');

  const load = useCallback(async () => {
    if (!canManage) return;
    const res = await apiRequest<{ items: InvoiceRow[] }>('/api/invoices');
    setItems(res.items);
  }, [canManage]);

  useEffect(() => {
    load();
    if (canManage) {
      apiRequest<{ items: PatientRecord[] }>('/api/patients?pageSize=100').then((r) => setPatients(r.items)).catch(() => {});
    }
  }, [load, canManage]);

  if (!canManage) return <EmptyState title={t.restrictedAccess} />;

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const unitCentimes = parseMadToCentimes(form.amountMad);
    const discountCentimes = parseMadToCentimes(form.discountMad);
    await apiRequest('/api/invoices', {
      method: 'POST',
      body: JSON.stringify({
        patientId: form.patientId,
        serviceLabel: form.serviceLabel,
        discountCentimes,
        insuranceType: form.insuranceType,
        items: [{ label: form.serviceLabel, quantity: 1, unitPriceCentimes: unitCentimes }],
      }),
    });
    setModalOpen(false);
    load();
  };

  const handlePayment = async (e: FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    await apiRequest('/api/payments', {
      method: 'POST',
      body: JSON.stringify({
        invoiceId: payTarget.id,
        amountCentimes: parseMadToCentimes(payAmount),
        method: payMethod,
      }),
    });
    setPayTarget(null);
    setPayAmount('');
    load();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.invoices}
        subtitle="Calculs financiers exacts en centimes (1 MAD = 100 centimes). Les paiements enregistrés sont immuables."
        actions={
          <button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}>
            <Plus className="w-4 h-4" />
            {t.quickActions.createInvoice}
          </button>
        }
      />

      {printInv && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 overflow-y-auto p-6 flex items-start justify-center">
          <div className="print-sheet w-full max-w-[210mm] bg-white text-slate-900 rounded-xl p-12 space-y-8">
            <header className="flex items-start justify-between border-b-2 border-[#0B2545] pb-5">
              <div>
                <h2 className="text-2xl font-bold text-[#0B2545]">Dr. Eyame Reda</h2>
                <p className="text-xs text-slate-600">{clinic?.specialty || 'Médecin généraliste'}</p>
                {clinic?.address && <p className="text-xs text-slate-500 mt-1">{clinic.address} {clinic.city}</p>}
                {clinic?.ice && <p className="text-xs text-slate-500 font-mono">ICE : {clinic.ice}</p>}
              </div>
              <div className="text-end text-xs">
                <p className="text-base font-bold font-mono">{printInv.invoice_number}</p>
                <p className="text-slate-500 mt-1 tabular-nums">{printInv.issue_date}</p>
              </div>
            </header>
            <div className="text-sm">
              <p><strong>Patient :</strong> {printInv.last_name} {printInv.first_name} ({printInv.patient_number})</p>
              {printInv.insurance_type !== 'NONE' && <p className="text-xs text-slate-500 mt-1">Couverture : {printInv.insurance_type}</p>}
            </div>
            <table className="w-full text-sm border-y border-slate-200">
              <thead>
                <tr className="text-xs text-slate-500 border-b border-slate-200">
                  <th className="py-2 text-start">Prestation</th>
                  <th className="py-2 text-end">Qté</th>
                  <th className="py-2 text-end">Montant</th>
                </tr>
              </thead>
              <tbody>
                {printInv.items.map((it) => (
                  <tr key={it.id} className="border-b border-slate-100">
                    <td className="py-3">{it.label}</td>
                    <td className="py-3 text-end tabular-nums">{it.quantity}</td>
                    <td className="py-3 text-end font-mono tabular-nums">{formatMAD(it.total_centimes, 'fr')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex justify-end">
              <div className="w-64 space-y-1.5 text-sm">
                <div className="flex justify-between"><span className="text-slate-500">Sous-total</span><span className="font-mono tabular-nums">{formatMAD(printInv.subtotal_centimes, 'fr')}</span></div>
                {printInv.discount_centimes > 0 && <div className="flex justify-between"><span className="text-slate-500">Remise</span><span className="font-mono tabular-nums">-{formatMAD(printInv.discount_centimes, 'fr')}</span></div>}
                <div className="flex justify-between font-bold text-base border-t border-slate-300 pt-2"><span>Total</span><span className="font-mono tabular-nums">{formatMAD(printInv.total_centimes, 'fr')}</span></div>
                <div className="flex justify-between text-xs text-teal-700"><span>Payé</span><span className="font-mono tabular-nums">{formatMAD(printInv.paid_centimes, 'fr')}</span></div>
                <div className="flex justify-between text-xs font-medium"><span>Reste dû</span><span className="font-mono tabular-nums">{formatMAD(printInv.balance_centimes, 'fr')}</span></div>
              </div>
            </div>
            <div className="flex justify-end gap-2 no-print">
              <button type="button" onClick={() => setPrintInv(null)} className={btnSecondaryCls}>{t.close}</button>
              <button type="button" onClick={() => window.print()} className={btnPrimaryCls}><Printer className="w-4 h-4" />{t.print}</button>
            </div>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <EmptyState title={t.noData} />
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">N° Facture</th>
                <th className="px-4 py-3 text-start font-medium">Patient</th>
                <th className="px-4 py-3 text-start font-medium">Date</th>
                <th className="px-4 py-3 text-end font-medium">Total</th>
                <th className="px-4 py-3 text-end font-medium">Reste dû</th>
                <th className="px-4 py-3 text-start font-medium">Statut</th>
                <th className="px-4 py-3 text-end font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((inv) => (
                <tr key={inv.id}>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums">{inv.invoice_number}</td>
                  <td className="px-4 py-3 font-medium">{inv.last_name} {inv.first_name}</td>
                  <td className="px-4 py-3 text-xs text-slate-500 tabular-nums">{inv.issue_date}</td>
                  <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">{formatMAD(inv.total_centimes, lang)}</td>
                  <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">{formatMAD(inv.balance_centimes, lang)}</td>
                  <td className={`px-4 py-3 text-xs font-medium ${statusTone(inv.status)}`}>{statusLabel(inv.status, lang)}</td>
                  <td className="px-4 py-3 text-end whitespace-nowrap space-x-2">
                    <button type="button" onClick={() => setPrintInv(inv)} className="text-xs px-2 py-1 rounded border border-slate-200 dark:border-slate-700 cursor-pointer">PDF</button>
                    {inv.balance_centimes > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setPayTarget(inv);
                          setPayAmount((inv.balance_centimes / 100).toFixed(2));
                        }}
                        className="text-xs px-2 py-1 rounded border border-teal-600/30 text-teal-700 dark:text-teal-400 cursor-pointer"
                      >
                        Encaisser
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={modalOpen} title={t.quickActions.createInvoice} onClose={() => setModalOpen(false)}>
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className={labelCls}>Patient *</label>
            <select className={inputCls} value={form.patientId} onChange={(e) => setForm({ ...form, patientId: e.target.value })} required>
              <option value="">Sélectionner...</option>
              {patients.map((p) => <option key={p.id} value={p.id}>{p.last_name} {p.first_name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Prestation *</label>
            <input className={inputCls} value={form.serviceLabel} onChange={(e) => setForm({ ...form, serviceLabel: e.target.value })} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className={labelCls}>Montant (MAD)</label><input type="number" step="0.01" min="0" className={inputCls} value={form.amountMad} onChange={(e) => setForm({ ...form, amountMad: e.target.value })} required /></div>
            <div><label className={labelCls}>Remise (MAD)</label><input type="number" step="0.01" min="0" className={inputCls} value={form.discountMad} onChange={(e) => setForm({ ...form, discountMad: e.target.value })} /></div>
          </div>
          <div>
            <label className={labelCls}>Couverture (AMO / CNSS / CNOPS)</label>
            <select className={inputCls} value={form.insuranceType} onChange={(e) => setForm({ ...form, insuranceType: e.target.value })}>
              <option value="NONE">Aucune</option><option value="AMO">AMO</option><option value="CNSS">CNSS</option><option value="CNOPS">CNOPS</option><option value="PRIVATE">Privée</option><option value="MUTUAL">Mutuelle</option>
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>{t.save}</button>
          </div>
        </form>
      </Modal>

      <Modal open={!!payTarget} title={`Encaisser ${payTarget?.invoice_number || ''}`} onClose={() => setPayTarget(null)}>
        <form onSubmit={handlePayment} className="space-y-4">
          <div><label className={labelCls}>Montant encaissé (MAD)</label><input type="number" step="0.01" min="0.01" className={inputCls} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} required /></div>
          <div>
            <label className={labelCls}>Mode de paiement</label>
            <select className={inputCls} value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
              <option value="cash">Espèces</option><option value="card">Carte bancaire</option><option value="transfer">Virement bancaire</option><option value="check">Chèque</option><option value="other">Autre</option>
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setPayTarget(null)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>Valider l’encaissement</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export function PaymentsPage({ user, lang }: { user: UserSession; lang: Lang }) {
  const t = translations[lang];
  const [items, setItems] = useState<Array<{ id: string; invoice_number: string; first_name: string; last_name: string; amount_centimes: number; method: string; paid_at: string }>>([]);
  const canManage = user.permissions.includes('invoices:manage');

  useEffect(() => {
    if (canManage) apiRequest<{ items: typeof items }>('/api/payments').then((r) => setItems(r.items)).catch(() => {});
  }, [canManage]);

  if (!canManage) return <EmptyState title={t.restrictedAccess} />;

  return (
    <div className="space-y-5">
      <PageHeader title={t.nav.payments} subtitle="Historique immuable des paiements encaissés en MAD." />
      {items.length === 0 ? <EmptyState title={t.noData} /> : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">Date</th>
                <th className="px-4 py-3 text-start font-medium">Facture</th>
                <th className="px-4 py-3 text-start font-medium">Patient</th>
                <th className="px-4 py-3 text-start font-medium">Mode</th>
                <th className="px-4 py-3 text-end font-medium">Montant</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-3 text-xs text-slate-500 tabular-nums">{formatDateCasablanca(p.paid_at, lang)}</td>
                  <td className="px-4 py-3 font-mono text-xs">{p.invoice_number}</td>
                  <td className="px-4 py-3 font-medium">{p.last_name} {p.first_name}</td>
                  <td className="px-4 py-3 text-xs">{statusLabel(p.method, lang)}</td>
                  <td className="px-4 py-3 text-end font-mono font-medium tabular-nums text-teal-700 dark:text-teal-400">{formatMAD(p.amount_centimes, lang)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ExpensesPage({ user, lang }: { user: UserSession; lang: Lang }) {
  const t = translations[lang];
  const [items, setItems] = useState<Array<{ id: string; category: string; description: string; amount_centimes: number; expense_date: string; payment_method: string; supplier_name: string }>>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({ category: 'supplies', description: '', amountMad: '', expenseDate: todayIsoDate(), paymentMethod: 'cash', supplierName: '' });
  const canRead = user.permissions.includes('finance:reports');

  const load = useCallback(() => {
    if (canRead) apiRequest<{ items: typeof items }>('/api/expenses').then((r) => setItems(r.items)).catch(() => {});
  }, [canRead]);

  useEffect(() => { load(); }, [load]);
  if (!canRead) return <EmptyState title={t.restrictedAccess} />;

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/expenses', {
      method: 'POST',
      body: JSON.stringify({
        category: form.category,
        description: form.description,
        amountCentimes: parseMadToCentimes(form.amountMad),
        expenseDate: form.expenseDate,
        paymentMethod: form.paymentMethod,
        supplierName: form.supplierName,
      }),
    });
    setModalOpen(false);
    setForm({ category: 'supplies', description: '', amountMad: '', expenseDate: todayIsoDate(), paymentMethod: 'cash', supplierName: '' });
    load();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.expenses}
        subtitle="Suivi des charges du cabinet médical par catégorie."
        actions={<button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}><Plus className="w-4 h-4" />{t.add}</button>}
      />
      {items.length === 0 ? <EmptyState title={t.noData} /> : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">Date</th>
                <th className="px-4 py-3 text-start font-medium">Catégorie</th>
                <th className="px-4 py-3 text-start font-medium">Description</th>
                <th className="px-4 py-3 text-start font-medium">Fournisseur</th>
                <th className="px-4 py-3 text-end font-medium">Montant</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((x) => (
                <tr key={x.id}>
                  <td className="px-4 py-3 text-xs tabular-nums">{x.expense_date}</td>
                  <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">{x.category}</td>
                  <td className="px-4 py-3 font-medium">{x.description}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{x.supplier_name || '—'}</td>
                  <td className="px-4 py-3 text-end font-mono text-xs tabular-nums text-rose-700 dark:text-rose-400">{formatMAD(x.amount_centimes, lang)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={modalOpen} title="Nouvelle dépense" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleAdd} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Catégorie</label>
              <select className={inputCls} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                <option value="rent">Loyer</option><option value="utilities">Eau / Électricité / Télécom</option><option value="supplies">Fournitures médicales</option><option value="equipment">Équipement</option><option value="salaries">Salaires</option><option value="maintenance">Maintenance</option><option value="taxes">Taxes</option><option value="other">Autre</option>
              </select>
            </div>
            <div><label className={labelCls}>Date</label><input type="date" className={inputCls} value={form.expenseDate} onChange={(e) => setForm({ ...form, expenseDate: e.target.value })} required /></div>
          </div>
          <div><label className={labelCls}>Description *</label><input className={inputCls} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} required /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className={labelCls}>Montant (MAD) *</label><input type="number" step="0.01" min="0.01" className={inputCls} value={form.amountMad} onChange={(e) => setForm({ ...form, amountMad: e.target.value })} required /></div>
            <div><label className={labelCls}>Fournisseur</label><input className={inputCls} value={form.supplierName} onChange={(e) => setForm({ ...form, supplierName: e.target.value })} /></div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>{t.save}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export function FinancialReportsPage({ user, lang }: { user: UserSession; lang: Lang }) {
  const t = translations[lang];
  const [month, setMonth] = useState(todayIsoDate().slice(0, 7));
  const [report, setReport] = useState<{
    dailyRevenueCentimes: number;
    monthlyRevenueCentimes: number;
    annualRevenueCentimes: number;
    monthlyExpensesCentimes: number;
    netMonthlyCentimes: number;
    outstandingCentimes: number;
    consultationsCount: number;
    byMethod: Array<{ method: string; total_centimes: number; count: number }>;
    monthlySeries: Array<{ month: string; revenueMad: number; expensesMad: number }>;
  } | null>(null);

  const canRead = user.permissions.includes('finance:reports');

  useEffect(() => {
    if (canRead) {
      apiRequest<NonNullable<typeof report>>(`/api/reports/financial?month=${month}`).then(setReport).catch(() => {});
    }
  }, [canRead, month]);

  if (!canRead) return <EmptyState title={t.restrictedAccess} />;

  const handleExport = async () => {
    const blob = await apiDownloadBlob(`/api/reports/financial/csv?month=${month}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rapport_financier_${month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.nav.reports}
        subtitle="Données réelles issues des paiements et dépenses enregistrés en MAD."
        actions={
          <div className="flex items-center gap-2">
            <input type="month" className={`${inputCls} w-auto`} value={month} onChange={(e) => setMonth(e.target.value)} />
            <button type="button" onClick={handleExport} className={btnSecondaryCls}><Download className="w-4 h-4" />{t.exportCsv}</button>
          </div>
        }
      />

      {report && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: 'Recettes du mois', val: formatMAD(report.monthlyRevenueCentimes, lang) },
              { label: 'Dépenses du mois', val: formatMAD(report.monthlyExpensesCentimes, lang) },
              { label: 'Résultat net mensuel', val: formatMAD(report.netMonthlyCentimes, lang) },
              { label: 'Solde impayé total', val: formatMAD(report.outstandingCentimes, lang) },
            ].map((k) => (
              <div key={k.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
                <p className="text-xs text-slate-500">{k.label}</p>
                <p className="mt-2 text-xl font-semibold tabular-nums font-mono">{k.val}</p>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <h2 className="text-sm font-semibold mb-4">Recettes vs Dépenses (année en cours, MAD)</h2>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={report.monthlySeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" opacity={0.4} />
                  <XAxis dataKey="month" tick={{ fontSize: 10, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  <Bar dataKey="revenueMad" name="Recettes (MAD)" fill="#0D9488" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="expensesMad" name="Dépenses (MAD)" fill="#0B2545" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <h2 className="text-sm font-semibold mb-3">Répartition par mode de paiement ({month})</h2>
            {report.byMethod.length === 0 ? <p className="text-xs text-slate-500">{t.noData}</p> : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {report.byMethod.map((m) => (
                  <div key={m.method} className="py-2.5 flex justify-between">
                    <span>{statusLabel(m.method, lang)} · {m.count} opération(s)</span>
                    <span className="font-mono tabular-nums font-medium">{formatMAD(m.total_centimes, lang)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
