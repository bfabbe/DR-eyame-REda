import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EmptyState, Modal, PageHeader, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiRequest } from '../lib/api';
import { enqueueOfflineAction } from '../lib/offlineDb';
import { statusLabel, statusTone, todayIsoDate } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { PatientRecord } from '../types';

interface AppointmentRow {
  id: string;
  patient_id: string;
  first_name: string;
  last_name: string;
  patient_number: string;
  phone: string;
  appointment_date: string;
  start_time: string;
  duration_min: number;
  reason: string;
  status: string;
  priority: string;
}

export function AppointmentsPage({ lang }: { lang: Lang }) {
  const t = translations[lang];
  const [items, setItems] = useState<AppointmentRow[]>([]);
  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [view, setView] = useState<'day' | 'week' | 'month' | 'list'>('day');
  const [selectedDate, setSelectedDate] = useState(todayIsoDate());
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const [form, setForm] = useState({
    patientId: '',
    appointmentDate: todayIsoDate(),
    startTime: '09:30',
    durationMin: 20,
    reason: '',
    notes: '',
    priority: 'normal',
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (view === 'day') {
        qs.set('from', selectedDate);
        qs.set('to', selectedDate);
      } else if (view === 'month') {
        qs.set('from', `${selectedDate.slice(0, 7)}-01`);
        qs.set('to', `${selectedDate.slice(0, 7)}-31`);
      }
      const res = await apiRequest<{ items: AppointmentRow[] }>(`/api/appointments?${qs}`);
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur');
    } finally {
      setLoading(false);
    }
  }, [view, selectedDate]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    apiRequest<{ items: PatientRecord[] }>('/api/patients?pageSize=100')
      .then((r) => setPatients(r.items))
      .catch(() => {});
  }, []);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      if (!navigator.onLine) {
        const clientId = crypto.randomUUID();
        await enqueueOfflineAction({
          idempotencyKey: `appt-${clientId}`,
          entityType: 'appointment',
          entityId: clientId,
          operation: 'create',
          clientRevision: 1,
          payload: form,
        });
        setModalOpen(false);
        setError('Hors ligne : rendez-vous enregistré dans la file de synchronisation.');
        return;
      }
      await apiRequest('/api/appointments', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setModalOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur');
    }
  };

  const updateStatus = async (id: string, status: string) => {
    await apiRequest(`/api/appointments/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    });
    await load();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.appointments}
        subtitle={lang === 'ar' ? 'تخطيط المواعيد اليومية والشهرية' : lang === 'en' ? 'Daily, weekly, and monthly schedule' : 'Planification et prévention des doublons horaires'}
        actions={
          <button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}>
            <Plus className="w-4 h-4" />
            {t.quickActions.newAppointment}
          </button>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
          {(['day', 'week', 'month', 'list'] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                view === v
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {v === 'day' ? (lang === 'ar' ? 'اليوم' : lang === 'en' ? 'Day' : 'Jour')
                : v === 'week' ? (lang === 'ar' ? 'الأسبوع' : lang === 'en' ? 'Week' : 'Semaine')
                : v === 'month' ? (lang === 'ar' ? 'الشهر' : lang === 'en' ? 'Month' : 'Mois')
                : (lang === 'ar' ? 'قائمة' : lang === 'en' ? 'List' : 'Liste')}
            </button>
          ))}
        </div>
        <input
          type="date"
          className={`${inputCls} w-auto`}
          value={selectedDate}
          onChange={(e) => setSelectedDate(e.target.value)}
        />
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-10 text-center text-sm text-slate-500">{t.loading}</div>
      ) : items.length === 0 ? (
        <EmptyState title={t.noData} />
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">Date & Heure</th>
                <th className="px-4 py-3 text-start font-medium">Patient</th>
                <th className="px-4 py-3 text-start font-medium">Motif</th>
                <th className="px-4 py-3 text-start font-medium">Statut</th>
                <th className="px-4 py-3 text-end font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((a) => (
                <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap">
                    {a.appointment_date} · {a.start_time} ({a.duration_min} min)
                  </td>
                  <td className="px-4 py-3 font-medium">
                    {a.last_name} {a.first_name}
                    <span className="ms-2 text-xs text-slate-400 font-mono">{a.phone}</span>
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{a.reason || '—'}</td>
                  <td className={`px-4 py-3 text-xs font-medium whitespace-nowrap ${statusTone(a.status)}`}>
                    {statusLabel(a.status, lang)}
                  </td>
                  <td className="px-4 py-3 text-end whitespace-nowrap">
                    <div className="inline-flex gap-1.5">
                      {a.status === 'scheduled' && (
                        <button type="button" onClick={() => updateStatus(a.id, 'confirmed')} className="text-xs px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                          Confirmer
                        </button>
                      )}
                      {(a.status === 'scheduled' || a.status === 'confirmed') && (
                        <button type="button" onClick={() => updateStatus(a.id, 'waiting')} className="text-xs px-2 py-1 rounded border border-teal-600/30 text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/40 cursor-pointer">
                          Arrivé
                        </button>
                      )}
                      {a.status !== 'cancelled' && a.status !== 'completed' && (
                        <button type="button" onClick={() => updateStatus(a.id, 'cancelled')} className="text-xs px-2 py-1 rounded text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer">
                          Annuler
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={modalOpen} title={t.quickActions.newAppointment} onClose={() => setModalOpen(false)}>
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className={labelCls}>Patient *</label>
            <select className={inputCls} value={form.patientId} onChange={(e) => setForm({ ...form, patientId: e.target.value })} required>
              <option value="">Sélectionner un patient...</option>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.last_name} {p.first_name} ({p.patient_number})
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>Date *</label>
              <input type="date" className={inputCls} value={form.appointmentDate} onChange={(e) => setForm({ ...form, appointmentDate: e.target.value })} required />
            </div>
            <div>
              <label className={labelCls}>Heure *</label>
              <input type="time" className={inputCls} value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} required />
            </div>
            <div>
              <label className={labelCls}>Durée (min)</label>
              <input type="number" min={5} max={180} className={inputCls} value={form.durationMin} onChange={(e) => setForm({ ...form, durationMin: Number(e.target.value) })} />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Priorité</label>
              <select className={inputCls} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                <option value="normal">Normale</option>
                <option value="urgent">Urgent</option>
                <option value="followup">Suivi</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Motif</label>
              <input className={inputCls} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setModalOpen(false)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>{t.save}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
