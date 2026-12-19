import { CheckCircle2, Plus, Printer, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EmptyState, Modal, PageHeader, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiRequest } from '../lib/api';
import { formatDateCasablanca, statusLabel, statusTone } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { ClinicSettings, PatientRecord, UserSession } from '../types';

interface RxItem {
  medicationName: string;
  dosage: string;
  frequency: string;
  duration: string;
  quantity: string;
  instructions: string;
}

interface PrescriptionRow {
  id: string;
  prescription_number: string;
  first_name: string;
  last_name: string;
  patient_number: string;
  language: 'fr' | 'ar' | 'en';
  doctor_notes: string;
  status: string;
  created_at: string;
  approved_at: string | null;
  items: Array<{
    id: string;
    medication_name: string;
    dosage: string;
    frequency: string;
    duration: string;
    quantity: string;
    instructions: string;
  }>;
}

export function PrescriptionsPage({
  user,
  clinic,
  lang,
}: {
  user: UserSession;
  clinic: ClinicSettings | null;
  lang: Lang;
}) {
  const t = translations[lang];
  const [list, setList] = useState<PrescriptionRow[]>([]);
  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [meds, setMeds] = useState<Array<{ id: string; name: string; strength: string; form: string }>>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [printRx, setPrintRx] = useState<PrescriptionRow | null>(null);
  const [patientId, setPatientId] = useState('');
  const [rxLang, setRxLang] = useState<'fr' | 'ar'>('fr');
  const [doctorNotes, setDoctorNotes] = useState('');
  const [items, setItems] = useState<RxItem[]>([
    { medicationName: '', dosage: '', frequency: '', duration: '', quantity: '', instructions: '' },
  ]);

  const canRead = user.permissions.includes('prescriptions:read');
  const canWrite = user.permissions.includes('prescriptions:write');
  const isDoctor = user.roleCode === 'DOCTOR';

  const load = useCallback(async () => {
    if (!canRead) return;
    const res = await apiRequest<{ items: PrescriptionRow[] }>('/api/prescriptions');
    setList(res.items);
  }, [canRead]);

  useEffect(() => {
    load();
    if (canRead) {
      apiRequest<{ items: PatientRecord[] }>('/api/patients?pageSize=100').then((r) => setPatients(r.items)).catch(() => {});
      apiRequest<{ items: typeof meds }>('/api/medications').then((r) => setMeds(r.items)).catch(() => {});
    }
  }, [load, canRead]);

  if (!canRead) {
    return <EmptyState title={t.restrictedAccess} />;
  }

  const updateItem = (idx: number, patch: Partial<RxItem>) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/prescriptions', {
      method: 'POST',
      body: JSON.stringify({
        patientId,
        language: rxLang,
        doctorNotes,
        items: items.filter((it) => it.medicationName.trim()),
      }),
    });
    setModalOpen(false);
    setPatientId('');
    setDoctorNotes('');
    setItems([{ medicationName: '', dosage: '', frequency: '', duration: '', quantity: '', instructions: '' }]);
    load();
  };

  const handleApprove = async (id: string) => {
    await apiRequest(`/api/prescriptions/${id}/approve`, { method: 'POST' });
    load();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.prescriptions}
        subtitle="Modèle d’ordonnance A4 bilingue (Français / Arabe RTL). Approbation réservée au médecin."
        actions={
          canWrite && (
            <button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}>
              <Plus className="w-4 h-4" />
              {t.quickActions.createPrescription}
            </button>
          )
        }
      />

      {printRx && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 overflow-y-auto p-6 flex items-start justify-center">
          <div
            dir={printRx.language === 'ar' ? 'rtl' : 'ltr'}
            className="print-sheet w-full max-w-[210mm] min-h-[260mm] bg-white text-slate-900 rounded-xl p-12 flex flex-col justify-between"
          >
            <div>
              <header className="flex items-start justify-between border-b-2 border-[#0B2545] pb-5 mb-8">
                <div>
                  <h2 className="text-2xl font-bold text-[#0B2545]">
                    {printRx.language === 'ar' ? 'د. أيام رضا' : 'Dr. Eyame Reda'}
                  </h2>
                  <p className="text-sm text-teal-700 font-medium mt-0.5">
                    {printRx.language === 'ar' ? 'طبيب عام' : clinic?.specialty || 'Médecin généraliste'}
                  </p>
                  {clinic?.address && <p className="text-xs text-slate-500 mt-2">{clinic.address}{clinic.city ? `, ${clinic.city}` : ''}</p>}
                  {(clinic?.phone || clinic?.email) && (
                    <p className="text-xs text-slate-500">
                      {clinic.phone}{clinic.phone && clinic.email ? ' · ' : ''}{clinic.email}
                    </p>
                  )}
                  {clinic?.inpe && <p className="text-xs text-slate-500 font-mono">INPE : {clinic.inpe}</p>}
                </div>
                <div className="text-end text-xs text-slate-600 space-y-1">
                  <p className="font-mono font-semibold text-slate-900">{printRx.prescription_number}</p>
                  <p className="tabular-nums">{formatDateCasablanca(printRx.created_at, printRx.language)}</p>
                </div>
              </header>

              <div className="mb-8 flex items-center justify-between text-sm">
                <p>
                  <strong>{printRx.language === 'ar' ? 'المريض(ة) :' : 'Patient :'}</strong>{' '}
                  {printRx.last_name} {printRx.first_name} ({printRx.patient_number})
                </p>
              </div>

              <h3 className="text-base font-bold tracking-wide text-center text-[#0B2545] mb-6 underline underline-offset-4">
                {printRx.language === 'ar' ? 'وصفة طبية' : 'ORDONNANCE MÉDICALE'}
              </h3>

              <div className="space-y-5">
                {printRx.items.map((it, i) => (
                  <div key={it.id} className="pb-4 border-b border-slate-100">
                    <p className="text-base font-semibold text-slate-900">
                      {i + 1}. {it.medication_name} {it.dosage && <span className="font-normal text-slate-700">— {it.dosage}</span>}
                    </p>
                    <p className="text-sm text-slate-600 mt-1 ps-5">
                      {[it.frequency, it.duration, it.quantity].filter(Boolean).join(' · ')}
                    </p>
                    {it.instructions && <p className="text-xs text-slate-500 mt-1 ps-5 italic">{it.instructions}</p>}
                  </div>
                ))}
              </div>

              {printRx.doctor_notes && (
                <div className="mt-8 p-4 rounded-lg bg-slate-50 text-xs text-slate-700">
                  <strong>{printRx.language === 'ar' ? 'ملاحظات الطبيب:' : 'Recommandations :'}</strong> {printRx.doctor_notes}
                </div>
              )}
            </div>

            <footer className="pt-12 flex items-end justify-between">
              <p className="text-xs text-slate-400">
                {printRx.status === 'signed'
                  ? (printRx.language === 'ar' ? 'وصفة موقعة ومعتمدة من الطبيب' : 'Ordonnance approuvée et signée')
                  : (printRx.language === 'ar' ? 'مسودة — غير موقعة' : 'Brouillon — non signé')}
              </p>
              <div className="text-center border-t border-slate-300 pt-2 w-52 text-xs text-slate-600">
                {printRx.language === 'ar' ? 'توقيع وخاتم الطبيب' : 'Signature & Cachet'}<br />
                <strong>{printRx.language === 'ar' ? 'د. أيام رضا' : 'Dr. Eyame Reda'}</strong>
              </div>
            </footer>

            <div className="flex justify-end gap-2 mt-6 no-print">
              <button type="button" onClick={() => setPrintRx(null)} className={btnSecondaryCls}>{t.close}</button>
              <button type="button" onClick={() => window.print()} className={btnPrimaryCls}>
                <Printer className="w-4 h-4" />
                {t.print}
              </button>
            </div>
          </div>
        </div>
      )}

      {list.length === 0 ? (
        <EmptyState title={t.noData} />
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {list.map((rx) => (
            <div key={rx.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 text-sm">
                  <span className="font-mono font-semibold text-slate-900 dark:text-white">{rx.prescription_number}</span>
                  <span className="text-slate-600 dark:text-slate-300">{rx.last_name} {rx.first_name}</span>
                  <span className={`text-xs font-medium ${statusTone(rx.status)}`}>· {statusLabel(rx.status, lang)}</span>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  {formatDateCasablanca(rx.created_at, lang)} · {rx.items.length} médicament(s) · {rx.language.toUpperCase()}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setPrintRx(rx)} className={btnSecondaryCls}>
                  <Printer className="w-3.5 h-3.5" />
                  A4 / PDF
                </button>
                {rx.status === 'draft' && isDoctor && (
                  <button type="button" onClick={() => handleApprove(rx.id)} className={btnPrimaryCls}>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Approuver & Signer
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={modalOpen} title={t.quickActions.createPrescription} onClose={() => setModalOpen(false)} maxWidth="max-w-3xl">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className={labelCls}>Patient *</label>
              <select className={inputCls} value={patientId} onChange={(e) => setPatientId(e.target.value)} required>
                <option value="">Sélectionner...</option>
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>{p.last_name} {p.first_name} ({p.patient_number})</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Langue du modèle</label>
              <select className={inputCls} value={rxLang} onChange={(e) => setRxLang(e.target.value as 'fr' | 'ar')}>
                <option value="fr">Français</option>
                <option value="ar">العربية (RTL)</option>
              </select>
            </div>
          </div>

          <datalist id="med-catalog">
            {meds.map((m) => (
              <option key={m.id} value={`${m.name}${m.strength ? ` ${m.strength}` : ''}${m.form ? ` (${m.form})` : ''}`} />
            ))}
          </datalist>

          <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">Lignes d’ordonnance</span>
              <button
                type="button"
                onClick={() => setItems([...items, { medicationName: '', dosage: '', frequency: '', duration: '', quantity: '', instructions: '' }])}
                className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
              >
                + Ajouter un médicament
              </button>
            </div>
            {items.map((it, idx) => (
              <div key={idx} className="grid grid-cols-1 sm:grid-cols-6 gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                <input
                  list="med-catalog"
                  className={`${inputCls} sm:col-span-2`}
                  placeholder="Médicament *"
                  value={it.medicationName}
                  onChange={(e) => updateItem(idx, { medicationName: e.target.value })}
                  required
                />
                <input className={inputCls} placeholder="Dosage" value={it.dosage} onChange={(e) => updateItem(idx, { dosage: e.target.value })} />
                <input className={inputCls} placeholder="Posologie / fréq." value={it.frequency} onChange={(e) => updateItem(idx, { frequency: e.target.value })} />
                <input className={inputCls} placeholder="Durée" value={it.duration} onChange={(e) => updateItem(idx, { duration: e.target.value })} />
                <div className="flex gap-1">
                  <input className={inputCls} placeholder="Qté" value={it.quantity} onChange={(e) => updateItem(idx, { quantity: e.target.value })} />
                  {items.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setItems(items.filter((_, i) => i !== idx))}
                      className="p-2 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <input
                  className={`${inputCls} sm:col-span-6`}
                  placeholder="Instructions d’administration (ex. après les repas)"
                  value={it.instructions}
                  onChange={(e) => updateItem(idx, { instructions: e.target.value })}
                />
              </div>
            ))}
          </div>

          <div>
            <label className={labelCls}>Notes du médecin</label>
            <textarea className={inputCls} rows={2} value={doctorNotes} onChange={(e) => setDoctorNotes(e.target.value)} />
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
