import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EmptyState, Modal, PageHeader, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiRequest } from '../lib/api';
import { formatTimeCasablanca, statusLabel, statusTone } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { PatientRecord } from '../types';

interface WaitingRow {
  id: string;
  patient_id: string;
  first_name: string;
  last_name: string;
  patient_number: string;
  appointment_time: string | null;
  arrived_at: string;
  position: number;
  priority: string;
  status: string;
  reason_short: string;
}

export function WaitingRoomPage({ lang }: { lang: Lang }) {
  const t = translations[lang];
  const [items, setItems] = useState<WaitingRow[]>([]);
  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({ patientId: '', priority: 'normal', reasonShort: '' });

  const load = useCallback(async () => {
    const res = await apiRequest<{ items: WaitingRow[] }>('/api/waiting-room');
    setItems(res.items);
  }, []);

  useEffect(() => {
    load();
    apiRequest<{ items: PatientRecord[] }>('/api/patients?pageSize=100')
      .then((r) => setPatients(r.items))
      .catch(() => {});
  }, [load]);

  const waitingMinutes = (iso: string) => {
    const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
    return `${diff} min`;
  };

  const addEntry = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/waiting-room', { method: 'POST', body: JSON.stringify(form) });
    setModalOpen(false);
    setForm({ patientId: '', priority: 'normal', reasonShort: '' });
    load();
  };

  const setStatus = async (id: string, status: string) => {
    await apiRequest(`/api/waiting-room/${id}`, { method: 'PUT', body: JSON.stringify({ status }) });
    load();
  };

  const move = async (idx: number, delta: number) => {
    const next = [...items];
    const target = idx + delta;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    setItems(next);
    await apiRequest('/api/waiting-room/reorder', {
      method: 'POST',
      body: JSON.stringify({ orderedIds: next.map((x) => x.id) }),
    });
    load();
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.waitingRoom}
        subtitle={lang === 'ar' ? 'إدارة قائمة الانتظار دون عرض البيانات السريرية الخاصة' : lang === 'en' ? 'Queue management with privacy-safe display' : 'Gestion de l’ordre de passage sans exposition des notes cliniques'}
        actions={
          <button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}>
            <Plus className="w-4 h-4" />
            {t.add}
          </button>
        }
      />

      {items.length === 0 ? (
        <EmptyState title={t.noData} />
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">#</th>
                <th className="px-4 py-3 text-start font-medium">Patient</th>
                <th className="px-4 py-3 text-start font-medium">Arrivée</th>
                <th className="px-4 py-3 text-start font-medium">Attente</th>
                <th className="px-4 py-3 text-start font-medium">Priorité</th>
                <th className="px-4 py-3 text-start font-medium">Statut</th>
                <th className="px-4 py-3 text-end font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((w, idx) => (
                <tr key={w.id}>
                  <td className="px-4 py-3 font-mono tabular-nums">{w.position}</td>
                  <td className="px-4 py-3 font-medium">
                    {w.last_name} {w.first_name}
                    {w.appointment_time && <span className="ms-2 text-xs text-slate-400 font-mono">RDV {w.appointment_time}</span>}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums">{formatTimeCasablanca(w.arrived_at)}</td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300">{waitingMinutes(w.arrived_at)}</td>
                  <td className={`px-4 py-3 text-xs font-medium ${statusTone(w.priority)}`}>{statusLabel(w.priority, lang)}</td>
                  <td className={`px-4 py-3 text-xs font-medium ${statusTone(w.status)}`}>{statusLabel(w.status, lang)}</td>
                  <td className="px-4 py-3 text-end whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button type="button" onClick={() => move(idx, -1)} className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer" aria-label="Monter">
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button type="button" onClick={() => move(idx, 1)} className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer" aria-label="Descendre">
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      {w.status === 'waiting' && (
                        <button type="button" onClick={() => setStatus(w.id, 'in_consultation')} className="text-xs px-2 py-1 rounded border border-teal-600/30 text-teal-700 dark:text-teal-400 cursor-pointer">
                          Appeler
                        </button>
                      )}
                      {w.status === 'in_consultation' && (
                        <button type="button" onClick={() => setStatus(w.id, 'completed')} className="text-xs px-2 py-1 rounded border border-slate-300 dark:border-slate-700 cursor-pointer">
                          Terminer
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

      <Modal open={modalOpen} title="Ajouter à la salle d’attente" onClose={() => setModalOpen(false)}>
        <form onSubmit={addEntry} className="space-y-4">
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
            <label className={labelCls}>Priorité</label>
            <select className={inputCls} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
              <option value="normal">Normale</option>
              <option value="urgent">Urgent</option>
              <option value="senior">Prioritaire</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Motif bref (non confidentiel)</label>
            <input className={inputCls} value={form.reasonShort} onChange={(e) => setForm({ ...form, reasonShort: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>{t.add}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
