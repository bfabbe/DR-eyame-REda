import { CheckCircle2, Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EmptyState, Modal, PageHeader, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiRequest } from '../lib/api';
import { statusLabel, statusTone } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { PatientRecord, UserSession } from '../types';

interface ExamRow {
  id: string;
  first_name: string;
  last_name: string;
  patient_number: string;
  exam_type: 'laboratory' | 'radiology';
  title: string;
  body_area: string;
  facility_name: string;
  requested_date: string;
  status: string;
  doctor_comments: string;
  results: Array<{ id: string; summary: string; recorded_at: string }>;
}

export function ExaminationsPage({
  type,
  user,
  lang,
}: {
  type: 'laboratory' | 'radiology';
  user: UserSession;
  lang: Lang;
}) {
  const t = translations[lang];
  const [items, setItems] = useState<ExamRow[]>([]);
  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [resultTarget, setResultTarget] = useState<ExamRow | null>(null);
  const [resultSummary, setResultSummary] = useState('');
  const [doctorComments, setDoctorComments] = useState('');
  const [form, setForm] = useState({ patientId: '', title: '', bodyArea: '', facilityName: '', clinicalNotes: '' });

  const canRead = user.permissions.includes('exams:read');
  const canWrite = user.permissions.includes('exams:write');
  const isDoctor = user.roleCode === 'DOCTOR';

  const load = useCallback(async () => {
    if (!canRead) return;
    const res = await apiRequest<{ items: ExamRow[] }>(`/api/examinations?type=${type}`);
    setItems(res.items);
  }, [type, canRead]);

  useEffect(() => {
    load();
    if (canRead) {
      apiRequest<{ items: PatientRecord[] }>('/api/patients?pageSize=100').then((r) => setPatients(r.items)).catch(() => {});
    }
  }, [load, canRead]);

  if (!canRead) return <EmptyState title={t.restrictedAccess} />;

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/examinations', {
      method: 'POST',
      body: JSON.stringify({ ...form, examType: type }),
    });
    setModalOpen(false);
    setForm({ patientId: '', title: '', bodyArea: '', facilityName: '', clinicalNotes: '' });
    load();
  };

  const handleSaveResult = async (e: FormEvent) => {
    e.preventDefault();
    if (!resultTarget) return;
    await apiRequest(`/api/examinations/${resultTarget.id}/results`, {
      method: 'POST',
      body: JSON.stringify({ summary: resultSummary, doctorComments }),
    });
    setResultTarget(null);
    setResultSummary('');
    setDoctorComments('');
    load();
  };

  const markReviewed = async (id: string) => {
    await apiRequest(`/api/examinations/${id}`, { method: 'PUT', body: JSON.stringify({ status: 'reviewed' }) });
    load();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={type === 'laboratory' ? t.nav.laboratory : t.nav.radiology}
        subtitle="Seul le médecin peut valider l’interprétation clinique des résultats."
        actions={
          canWrite && (
            <button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}>
              <Plus className="w-4 h-4" />
              Nouvelle demande
            </button>
          )
        }
      />

      {items.length === 0 ? (
        <EmptyState title={t.noData} />
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {items.map((ex) => (
            <div key={ex.id} className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="space-y-1">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {ex.title}
                  {ex.body_area && <span className="font-normal text-slate-500"> · {ex.body_area}</span>}
                </p>
                <p className="text-xs text-slate-500">
                  {ex.last_name} {ex.first_name} ({ex.patient_number}) · {ex.requested_date}
                  {ex.facility_name ? ` · ${ex.facility_name}` : ''}
                </p>
                <p className={`text-xs font-medium ${statusTone(ex.status)}`}>{statusLabel(ex.status, lang)}</p>
                {ex.results.length > 0 && (
                  <p className="text-xs text-slate-700 dark:text-slate-300 mt-2">
                    <strong>Résultat :</strong> {ex.results[0].summary}
                  </p>
                )}
              </div>
              <div className="flex gap-2 shrink-0">
                {canWrite && ex.status !== 'reviewed' && (
                  <button type="button" onClick={() => setResultTarget(ex)} className={btnSecondaryCls}>
                    Saisir résultat
                  </button>
                )}
                {isDoctor && ex.status === 'results_received' && (
                  <button type="button" onClick={() => markReviewed(ex.id)} className={btnPrimaryCls}>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Valider
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={modalOpen} title={type === 'laboratory' ? 'Demande d’analyse' : 'Demande d’imagerie'} onClose={() => setModalOpen(false)}>
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className={labelCls}>Patient *</label>
            <select className={inputCls} value={form.patientId} onChange={(e) => setForm({ ...form, patientId: e.target.value })} required>
              <option value="">Sélectionner...</option>
              {patients.map((p) => <option key={p.id} value={p.id}>{p.last_name} {p.first_name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Examen demandé *</label>
            <input className={inputCls} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
          </div>
          {type === 'radiology' && (
            <div>
              <label className={labelCls}>Zone anatomique</label>
              <input className={inputCls} value={form.bodyArea} onChange={(e) => setForm({ ...form, bodyArea: e.target.value })} />
            </div>
          )}
          <div>
            <label className={labelCls}>{type === 'laboratory' ? 'Laboratoire' : 'Centre d’imagerie'}</label>
            <input className={inputCls} value={form.facilityName} onChange={(e) => setForm({ ...form, facilityName: e.target.value })} />
          </div>
          <div>
            <label className={labelCls}>Notes cliniques</label>
            <textarea className={inputCls} rows={2} value={form.clinicalNotes} onChange={(e) => setForm({ ...form, clinicalNotes: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>{t.save}</button>
          </div>
        </form>
      </Modal>

      <Modal open={!!resultTarget} title="Enregistrer un résultat" onClose={() => setResultTarget(null)}>
        <form onSubmit={handleSaveResult} className="space-y-4">
          <div>
            <label className={labelCls}>Résumé des résultats *</label>
            <textarea className={inputCls} rows={4} value={resultSummary} onChange={(e) => setResultSummary(e.target.value)} required />
          </div>
          <div>
            <label className={labelCls}>Commentaires du médecin</label>
            <textarea className={inputCls} rows={2} value={doctorComments} onChange={(e) => setDoctorComments(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setResultTarget(null)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>{t.save}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
