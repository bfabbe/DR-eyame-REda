import { FileSignature, Lock, Plus, Printer } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EmptyState, Modal, PageHeader, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiRequest } from '../lib/api';
import { enqueueOfflineAction } from '../lib/offlineDb';
import { formatDateTimeCasablanca, statusLabel, statusTone } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { ClinicSettings, PatientRecord, UserSession } from '../types';

interface ConsultationRow {
  id: string;
  patient_id: string;
  first_name: string;
  last_name: string;
  patient_number: string;
  consulted_at: string;
  reason: string;
  symptoms: string;
  observations: string;
  bp_systolic: number | null;
  bp_diastolic: number | null;
  temperature_c: number | null;
  weight_kg: number | null;
  height_cm: number | null;
  pulse_bpm: number | null;
  spo2_pct: number | null;
  diagnosis: string;
  treatment_plan: string;
  medical_notes: string;
  follow_up_date: string;
  status: string;
  revision: number;
}

export function ConsultationsPage({
  user,
  clinic,
  lang,
}: {
  user: UserSession;
  clinic: ClinicSettings | null;
  lang: Lang;
}) {
  const t = translations[lang];
  const [items, setItems] = useState<ConsultationRow[]>([]);
  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [amendTarget, setAmendTarget] = useState<ConsultationRow | null>(null);
  const [printTarget, setPrintTarget] = useState<ConsultationRow | null>(null);
  const [amendReason, setAmendReason] = useState('');
  const [amendDiagnosis, setAmendDiagnosis] = useState('');
  const [amendNotes, setAmendNotes] = useState('');
  const [error, setError] = useState('');

  const [form, setForm] = useState({
    patientId: '',
    reason: '',
    symptoms: '',
    observations: '',
    bpSystolic: '',
    bpDiastolic: '',
    temperatureC: '',
    weightKg: '',
    heightCm: '',
    pulseBpm: '',
    spo2Pct: '',
    diagnosis: '',
    treatmentPlan: '',
    medicalNotes: '',
    followUpDate: '',
  });

  const canRead = user.permissions.includes('clinical:read');
  const canWrite = user.permissions.includes('clinical:write');
  const isDoctor = user.roleCode === 'DOCTOR';

  const load = useCallback(async () => {
    if (!canRead) return;
    const res = await apiRequest<{ items: ConsultationRow[] }>('/api/consultations');
    setItems(res.items);
  }, [canRead]);

  useEffect(() => {
    load();
    if (canRead) {
      apiRequest<{ items: PatientRecord[] }>('/api/patients?pageSize=100')
        .then((r) => setPatients(r.items))
        .catch(() => {});
    }
  }, [load, canRead]);

  if (!canRead) {
    return <EmptyState title={t.restrictedAccess} description="Les notes cliniques et diagnostics sont confidentiels." />;
  }

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const payload = {
      patientId: form.patientId,
      reason: form.reason,
      symptoms: form.symptoms,
      observations: form.observations,
      bpSystolic: form.bpSystolic ? Number(form.bpSystolic) : null,
      bpDiastolic: form.bpDiastolic ? Number(form.bpDiastolic) : null,
      temperatureC: form.temperatureC ? Number(form.temperatureC) : null,
      weightKg: form.weightKg ? Number(form.weightKg) : null,
      heightCm: form.heightCm ? Number(form.heightCm) : null,
      pulseBpm: form.pulseBpm ? Number(form.pulseBpm) : null,
      spo2Pct: form.spo2Pct ? Number(form.spo2Pct) : null,
      diagnosis: form.diagnosis,
      treatmentPlan: form.treatmentPlan,
      medicalNotes: form.medicalNotes,
      followUpDate: form.followUpDate,
    };

    try {
      if (!navigator.onLine) {
        const clientId = crypto.randomUUID();
        await enqueueOfflineAction({
          idempotencyKey: `cons-${clientId}`,
          entityType: 'consultation_draft',
          entityId: clientId,
          operation: 'create',
          clientRevision: 1,
          payload,
        });
        setModalOpen(false);
        setError('Hors ligne : brouillon de consultation enregistré localement pour synchronisation.');
        return;
      }
      await apiRequest('/api/consultations', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setModalOpen(false);
      setForm({
        patientId: '', reason: '', symptoms: '', observations: '', bpSystolic: '', bpDiastolic: '',
        temperatureC: '', weightKg: '', heightCm: '', pulseBpm: '', spo2Pct: '',
        diagnosis: '', treatmentPlan: '', medicalNotes: '', followUpDate: '',
      });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur');
    }
  };

  const handleFinalize = async (id: string) => {
    try {
      await apiRequest(`/api/consultations/${id}/finalize`, { method: 'POST' });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur');
    }
  };

  const handleAmend = async (e: FormEvent) => {
    e.preventDefault();
    if (!amendTarget) return;
    try {
      await apiRequest(`/api/consultations/${amendTarget.id}/amendments`, {
        method: 'POST',
        body: JSON.stringify({
          reason: amendReason,
          diagnosis: amendDiagnosis,
          medicalNotes: amendNotes,
        }),
      });
      setAmendTarget(null);
      setAmendReason('');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.consultations}
        subtitle="Les consultations finalisées sont immuables et corrigées uniquement par avenant traçable."
        actions={
          canWrite && (
            <button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}>
              <Plus className="w-4 h-4" />
              {t.quickActions.startConsultation}
            </button>
          )
        }
      />

      {error && (
        <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
          {error}
        </div>
      )}

      {/* Printable Consultation Summary */}
      {printTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 overflow-y-auto p-6 flex items-start justify-center">
          <div className="print-sheet w-full max-w-2xl bg-white text-slate-900 rounded-xl p-10 space-y-6">
            <div className="flex items-start justify-between border-b-2 border-[#0B2545] pb-4">
              <div>
                <h2 className="text-xl font-bold text-[#0B2545]">Dr. Eyame Reda</h2>
                <p className="text-xs text-slate-600">{clinic?.specialty || 'Médecine générale'}</p>
                {clinic?.address && <p className="text-xs text-slate-500 mt-1">{clinic.address} {clinic.city}</p>}
                {clinic?.phone && <p className="text-xs text-slate-500">{clinic.phone}</p>}
              </div>
              <div className="text-end text-xs text-slate-600">
                <p className="font-semibold">Compte-rendu de consultation</p>
                <p className="mt-1 tabular-nums">{formatDateTimeCasablanca(printTarget.consulted_at, lang)}</p>
              </div>
            </div>
            <div className="text-sm space-y-2">
              <p><strong>Patient :</strong> {printTarget.last_name} {printTarget.first_name} ({printTarget.patient_number})</p>
              {printTarget.reason && <p><strong>Motif :</strong> {printTarget.reason}</p>}
              <p className="text-xs text-slate-600 tabular-nums">
                Constantes : {printTarget.bp_systolic && printTarget.bp_diastolic ? `TA ${printTarget.bp_systolic}/${printTarget.bp_diastolic} mmHg · ` : ''}
                {printTarget.temperature_c ? `T° ${printTarget.temperature_c} °C · ` : ''}
                {printTarget.pulse_bpm ? `Pouls ${printTarget.pulse_bpm} bpm · ` : ''}
                {printTarget.spo2_pct ? `SpO2 ${printTarget.spo2_pct}% · ` : ''}
                {printTarget.weight_kg ? `Poids ${printTarget.weight_kg} kg` : ''}
              </p>
              {printTarget.observations && <div className="pt-2"><strong>Observations :</strong><p className="mt-1 whitespace-pre-wrap">{printTarget.observations}</p></div>}
              {printTarget.diagnosis && <div className="pt-2"><strong>Diagnostic :</strong><p className="mt-1 whitespace-pre-wrap">{printTarget.diagnosis}</p></div>}
              {printTarget.treatment_plan && <div className="pt-2"><strong>Plan thérapeutique :</strong><p className="mt-1 whitespace-pre-wrap">{printTarget.treatment_plan}</p></div>}
            </div>
            <div className="pt-8 flex justify-between items-end">
              <p className="text-xs text-slate-400">Réf. v{printTarget.revision} · {statusLabel(printTarget.status, lang)}</p>
              <div className="text-center border-t border-slate-300 pt-2 w-48 text-xs text-slate-600">
                Signature & Cachet<br />Dr. Eyame Reda
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-4 no-print">
              <button type="button" onClick={() => setPrintTarget(null)} className={btnSecondaryCls}>{t.close}</button>
              <button type="button" onClick={() => window.print()} className={btnPrimaryCls}>
                <Printer className="w-4 h-4" />
                {t.print}
              </button>
            </div>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <EmptyState title={t.noData} />
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {items.map((c) => (
            <div key={c.id} className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {c.last_name} {c.first_name}
                  </span>
                  <span className="text-xs text-slate-400 font-mono">{c.patient_number}</span>
                  <span className={`text-xs font-medium ${statusTone(c.status)}`}>
                    · {statusLabel(c.status, lang)} (v{c.revision})
                  </span>
                </div>
                <p className="text-xs text-slate-500 tabular-nums">{formatDateTimeCasablanca(c.consulted_at, lang)}</p>
                {c.diagnosis && <p className="text-sm text-slate-800 dark:text-slate-200 mt-1"><strong>Diagnostic :</strong> {c.diagnosis}</p>}
                {c.reason && <p className="text-xs text-slate-500">Motif : {c.reason}</p>}
                <p className="text-xs text-slate-500 tabular-nums">
                  {c.bp_systolic && c.bp_diastolic ? `TA ${c.bp_systolic}/${c.bp_diastolic} · ` : ''}
                  {c.temperature_c ? `${c.temperature_c} °C · ` : ''}
                  {c.pulse_bpm ? `${c.pulse_bpm} bpm · ` : ''}
                  {c.spo2_pct ? `SpO2 ${c.spo2_pct}% · ` : ''}
                  {c.weight_kg ? `${c.weight_kg} kg` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button type="button" onClick={() => setPrintTarget(c)} className={btnSecondaryCls}>
                  <Printer className="w-3.5 h-3.5" />
                  {t.print}
                </button>
                {c.status === 'draft' && isDoctor && (
                  <button type="button" onClick={() => handleFinalize(c.id)} className={btnPrimaryCls}>
                    <Lock className="w-3.5 h-3.5" />
                    Finaliser
                  </button>
                )}
                {c.status === 'finalized' && isDoctor && (
                  <button
                    type="button"
                    onClick={() => {
                      setAmendTarget(c);
                      setAmendDiagnosis(c.diagnosis);
                      setAmendNotes(c.medical_notes);
                    }}
                    className={btnSecondaryCls}
                  >
                    <FileSignature className="w-3.5 h-3.5" />
                    Avenant
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create consultation modal */}
      <Modal open={modalOpen} title={t.quickActions.startConsultation} onClose={() => setModalOpen(false)} maxWidth="max-w-3xl">
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Patient *</label>
              <select className={inputCls} value={form.patientId} onChange={(e) => setForm({ ...form, patientId: e.target.value })} required>
                <option value="">Sélectionner...</option>
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>{p.last_name} {p.first_name} ({p.patient_number})</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Motif de consultation</label>
              <input className={inputCls} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div>
              <label className={labelCls}>TA Sys (mmHg)</label>
              <input type="number" className={inputCls} value={form.bpSystolic} onChange={(e) => setForm({ ...form, bpSystolic: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>TA Dia (mmHg)</label>
              <input type="number" className={inputCls} value={form.bpDiastolic} onChange={(e) => setForm({ ...form, bpDiastolic: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>T° (°C)</label>
              <input type="number" step="0.1" className={inputCls} value={form.temperatureC} onChange={(e) => setForm({ ...form, temperatureC: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Pouls (bpm)</label>
              <input type="number" className={inputCls} value={form.pulseBpm} onChange={(e) => setForm({ ...form, pulseBpm: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>SpO2 (%)</label>
              <input type="number" className={inputCls} value={form.spo2Pct} onChange={(e) => setForm({ ...form, spo2Pct: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Poids (kg)</label>
              <input type="number" step="0.1" className={inputCls} value={form.weightKg} onChange={(e) => setForm({ ...form, weightKg: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Taille (cm)</label>
              <input type="number" className={inputCls} value={form.heightCm} onChange={(e) => setForm({ ...form, heightCm: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Suivi prévu</label>
              <input type="date" className={inputCls} value={form.followUpDate} onChange={(e) => setForm({ ...form, followUpDate: e.target.value })} />
            </div>
          </div>

          <div>
            <label className={labelCls}>Symptômes</label>
            <textarea className={inputCls} rows={2} value={form.symptoms} onChange={(e) => setForm({ ...form, symptoms: e.target.value })} />
          </div>
          <div>
            <label className={labelCls}>Examen clinique / Observations</label>
            <textarea className={inputCls} rows={2} value={form.observations} onChange={(e) => setForm({ ...form, observations: e.target.value })} />
          </div>
          <div>
            <label className={labelCls}>Diagnostic saisi par le médecin</label>
            <input className={inputCls} value={form.diagnosis} onChange={(e) => setForm({ ...form, diagnosis: e.target.value })} />
          </div>
          <div>
            <label className={labelCls}>Plan de traitement</label>
            <textarea className={inputCls} rows={2} value={form.treatmentPlan} onChange={(e) => setForm({ ...form, treatmentPlan: e.target.value })} />
          </div>
          <div>
            <label className={labelCls}>Notes médicales confidentielles</label>
            <textarea className={inputCls} rows={2} value={form.medicalNotes} onChange={(e) => setForm({ ...form, medicalNotes: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>{t.save} (brouillon)</button>
          </div>
        </form>
      </Modal>

      {/* Traceable Amendment Modal */}
      <Modal open={!!amendTarget} title="Avenant médical traçable" onClose={() => setAmendTarget(null)}>
        <form onSubmit={handleAmend} className="space-y-4">
          <p className="text-xs text-slate-500">
            La version précédente (v{amendTarget?.revision}) sera conservée intégralement dans le journal des avenants.
          </p>
          <div>
            <label className={labelCls}>Motif de l’avenant *</label>
            <input className={inputCls} value={amendReason} onChange={(e) => setAmendReason(e.target.value)} required minLength={5} />
          </div>
          <div>
            <label className={labelCls}>Diagnostic révisé</label>
            <input className={inputCls} value={amendDiagnosis} onChange={(e) => setAmendDiagnosis(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Notes médicales révisées</label>
            <textarea className={inputCls} rows={3} value={amendNotes} onChange={(e) => setAmendNotes(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAmendTarget(null)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>Enregistrer l’avenant</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
