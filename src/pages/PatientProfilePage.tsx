import { AlertTriangle, ArrowLeft, Plus, Lock } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EmptyState, PageHeader, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiRequest } from '../lib/api';
import { calcAge, formatDateCasablanca, formatMAD, statusLabel, statusTone } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { PatientRecord, RouteId, UserSession } from '../types';

type ProfileTab =
  | 'overview'
  | 'history'
  | 'consultations'
  | 'prescriptions'
  | 'lab'
  | 'radiology'
  | 'documents'
  | 'invoices'
  | 'payments';

interface PatientBundle {
  patient: PatientRecord;
  contacts: Array<{ id: string; name: string; relationship: string; phone: string }>;
  allergies: Array<{ id: string; substance: string; severity: string; reaction: string }>;
  conditions: Array<{ id: string; name: string; onset_date: string; status: string }>;
  history: Array<{ id: string; category: string; title: string; event_date: string; details: string }>;
  appointments: Array<{ id: string; appointment_date: string; start_time: string; reason: string; status: string }>;
  consultations: Array<{ id: string; consulted_at: string; reason: string; diagnosis: string; status: string }>;
  prescriptions: Array<{ id: string; prescription_number: string; status: string; created_at: string }>;
  examinations: Array<{ id: string; exam_type: string; title: string; requested_date: string; status: string }>;
  documents: Array<{ id: string; title: string; doc_type: string; status: string; created_at: string }>;
  invoices: Array<{ id: string; invoice_number: string; issue_date: string; total_centimes: number; balance_centimes: number; status: string }>;
  payments: Array<{ id: string; paid_at: string; amount_centimes: number; method: string }>;
  access: { canClinical: boolean; canRx: boolean; canExams: boolean; canInvoices: boolean };
}

export function PatientProfilePage({
  patientId,
  user,
  lang,
  onBack,
  onNavigate,
}: {
  patientId: string;
  user: UserSession;
  lang: Lang;
  onBack: () => void;
  onNavigate: (route: RouteId) => void;
}) {
  const t = translations[lang];
  const [bundle, setBundle] = useState<PatientBundle | null>(null);
  const [tab, setTab] = useState<ProfileTab>('overview');
  const [loading, setLoading] = useState(true);
  const [allergyInput, setAllergyInput] = useState('');
  const [historyTitle, setHistoryTitle] = useState('');
  const [historyCategory, setHistoryCategory] = useState('medical');
  const [conditionInput, setConditionInput] = useState('');

  const load = useCallback(() => {
    setLoading(true);
    apiRequest<PatientBundle>(`/api/patients/${patientId}`)
      .then((res) => setBundle(res))
      .finally(() => setLoading(false));
  }, [patientId]);

  useEffect(() => {
    load();
  }, [load]);

  const addAllergy = async (e: FormEvent) => {
    e.preventDefault();
    if (!allergyInput.trim()) return;
    await apiRequest(`/api/patients/${patientId}/allergies`, {
      method: 'POST',
      body: JSON.stringify({ substance: allergyInput.trim(), severity: 'moderate' }),
    });
    setAllergyInput('');
    load();
  };

  const addHistory = async (e: FormEvent) => {
    e.preventDefault();
    if (!historyTitle.trim()) return;
    await apiRequest(`/api/patients/${patientId}/history`, {
      method: 'POST',
      body: JSON.stringify({ category: historyCategory, title: historyTitle.trim() }),
    });
    setHistoryTitle('');
    load();
  };

  const addCondition = async (e: FormEvent) => {
    e.preventDefault();
    if (!conditionInput.trim()) return;
    await apiRequest(`/api/patients/${patientId}/conditions`, {
      method: 'POST',
      body: JSON.stringify({ name: conditionInput.trim() }),
    });
    setConditionInput('');
    load();
  };

  if (loading || !bundle) {
    return <div className="py-12 text-center text-sm text-slate-500">{t.loading}</div>;
  }

  const p = bundle.patient;
  const canWriteClinical = user.permissions.includes('clinical:write');

  const tabs: Array<{ id: ProfileTab; label: string; restricted?: boolean }> = [
    { id: 'overview', label: lang === 'ar' ? 'نظرة عامة' : lang === 'en' ? 'Overview' : 'Aperçu' },
    { id: 'history', label: lang === 'ar' ? 'السجل الطبي' : lang === 'en' ? 'Medical History' : 'Antécédents', restricted: !bundle.access.canClinical },
    { id: 'consultations', label: t.nav.consultations, restricted: !bundle.access.canClinical },
    { id: 'prescriptions', label: t.nav.prescriptions, restricted: !bundle.access.canRx },
    { id: 'lab', label: t.nav.laboratory, restricted: !bundle.access.canExams },
    { id: 'radiology', label: t.nav.radiology, restricted: !bundle.access.canExams },
    { id: 'documents', label: t.nav.documents },
    { id: 'invoices', label: t.nav.invoices, restricted: !bundle.access.canInvoices },
    { id: 'payments', label: t.nav.payments, restricted: !bundle.access.canInvoices },
  ];

  return (
    <div className="space-y-5">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        {t.nav.patients}
      </button>

      <PageHeader
        title={`${p.last_name.toUpperCase()} ${p.first_name}`}
        subtitle={`${p.patient_number} · ${calcAge(p.date_of_birth)} ans · ${p.gender} · ${p.phone || '—'}${p.insurance_type !== 'NONE' ? ` · ${p.insurance_type}` : ''}`}
        actions={
          <>
            {canWriteClinical && (
              <button type="button" onClick={() => onNavigate('consultations')} className={btnPrimaryCls}>
                <Plus className="w-4 h-4" />
                {t.quickActions.startConsultation}
              </button>
            )}
          </>
        }
      />

      {/* Allergy banner */}
      {bundle.access.canClinical && bundle.allergies.length > 0 && (
        <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 text-sm text-rose-800 dark:text-rose-200">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">Allergies signalées : </span>
            <span>{bundle.allergies.map((a) => a.substance).join(' · ')}</span>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-slate-200 dark:border-slate-800">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-t-lg whitespace-nowrap shrink-0 cursor-pointer border-b-2 transition-colors ${
              tab === item.id
                ? 'border-teal-600 text-teal-700 dark:text-teal-400'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {item.restricted && <Lock className="w-3 h-3" />}
            {item.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {tab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Chronologie du dossier
            </h2>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {bundle.appointments.slice(0, 6).map((a) => (
                <div key={a.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <span className="font-medium text-slate-900 dark:text-slate-100">RDV · {a.appointment_date} {a.start_time}</span>
                    {a.reason && <span className="text-slate-500"> — {a.reason}</span>}
                  </div>
                  <span className={statusTone(a.status)}>{statusLabel(a.status, lang)}</span>
                </div>
              ))}
              {bundle.consultations.slice(0, 6).map((c) => (
                <div key={c.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <span className="font-medium text-slate-900 dark:text-slate-100">Consultation · {formatDateCasablanca(c.consulted_at, lang)}</span>
                    {c.diagnosis && <span className="text-slate-500"> — {c.diagnosis}</span>}
                  </div>
                  <span className={statusTone(c.status)}>{statusLabel(c.status, lang)}</span>
                </div>
              ))}
              {bundle.appointments.length === 0 && bundle.consultations.length === 0 && (
                <p className="py-6 text-xs text-slate-500 text-center">{t.noData}</p>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 text-xs">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Coordonnées & Couverture</h2>
            <p><span className="text-slate-500">Date de naissance :</span> <span className="text-slate-900 dark:text-slate-100 tabular-nums">{p.date_of_birth}</span></p>
            <p><span className="text-slate-500">Téléphone :</span> <span className="font-mono text-slate-900 dark:text-slate-100">{p.phone || '—'}</span></p>
            <p><span className="text-slate-500">Email :</span> <span className="text-slate-900 dark:text-slate-100">{p.email || '—'}</span></p>
            <p><span className="text-slate-500">Ville :</span> <span className="text-slate-900 dark:text-slate-100">{p.city || '—'}</span></p>
            <p><span className="text-slate-500">Couverture :</span> <span className="text-slate-900 dark:text-slate-100">{p.insurance_type}{p.insurance_number ? ` · ${p.insurance_number}` : ''}</span></p>
            {bundle.contacts.map((c) => (
              <div key={c.id} className="pt-2 border-t border-slate-100 dark:border-slate-800">
                <p className="text-slate-500">Urgence ({c.relationship || 'contact'})</p>
                <p className="text-slate-900 dark:text-slate-100 font-medium">{c.name} · {c.phone}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'history' && (
        !bundle.access.canClinical ? (
          <EmptyState title={t.restrictedAccess} />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <h3 className="text-sm font-semibold">Allergies</h3>
              {canWriteClinical && (
                <form onSubmit={addAllergy} className="flex gap-2">
                  <input className={inputCls} placeholder="Nouvelle allergie..." value={allergyInput} onChange={(e) => setAllergyInput(e.target.value)} />
                  <button type="submit" className={btnSecondaryCls}>{t.add}</button>
                </form>
              )}
              <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {bundle.allergies.map((a) => (
                  <li key={a.id} className="py-2 text-rose-700 dark:text-rose-400">{a.substance}</li>
                ))}
                {bundle.allergies.length === 0 && <li className="py-2 text-xs text-slate-400">Aucune allergie connue</li>}
              </ul>
            </section>

            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <h3 className="text-sm font-semibold">Pathologies chroniques</h3>
              {canWriteClinical && (
                <form onSubmit={addCondition} className="flex gap-2">
                  <input className={inputCls} placeholder="Ex. HTA, Diabète..." value={conditionInput} onChange={(e) => setConditionInput(e.target.value)} />
                  <button type="submit" className={btnSecondaryCls}>{t.add}</button>
                </form>
              )}
              <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {bundle.conditions.map((c) => (
                  <li key={c.id} className="py-2">{c.name}</li>
                ))}
                {bundle.conditions.length === 0 && <li className="py-2 text-xs text-slate-400">{t.noData}</li>}
              </ul>
            </section>

            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <h3 className="text-sm font-semibold">Antécédents médicaux / chirurgicaux</h3>
              {canWriteClinical && (
                <form onSubmit={addHistory} className="space-y-2">
                  <select className={inputCls} value={historyCategory} onChange={(e) => setHistoryCategory(e.target.value)}>
                    <option value="medical">Médical</option>
                    <option value="surgical">Chirurgical</option>
                    <option value="family">Familial</option>
                    <option value="vaccination">Vaccination</option>
                  </select>
                  <div className="flex gap-2">
                    <input className={inputCls} placeholder="Description..." value={historyTitle} onChange={(e) => setHistoryTitle(e.target.value)} />
                    <button type="submit" className={btnSecondaryCls}>{t.add}</button>
                  </div>
                </form>
              )}
              <ul className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {bundle.history.map((h) => (
                  <li key={h.id} className="py-2">
                    <span className="text-xs text-slate-500">{h.category} · </span>
                    {h.title}
                  </li>
                ))}
                {bundle.history.length === 0 && <li className="py-2 text-xs text-slate-400">{t.noData}</li>}
              </ul>
            </section>
          </div>
        )
      )}

      {tab === 'consultations' && (!bundle.access.canClinical ? <EmptyState title={t.restrictedAccess} /> : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {bundle.consultations.length === 0 ? <div className="p-8 text-xs text-slate-500 text-center">{t.noData}</div> :
            bundle.consultations.map((c) => (
              <div key={c.id} className="p-4 flex items-center justify-between gap-4 text-sm">
                <div>
                  <p className="font-medium text-slate-900 dark:text-slate-100">{c.diagnosis || c.reason || 'Consultation'}</p>
                  <p className="text-xs text-slate-500">{formatDateCasablanca(c.consulted_at, lang)}</p>
                </div>
                <span className={`text-xs font-medium ${statusTone(c.status)}`}>{statusLabel(c.status, lang)}</span>
              </div>
            ))}
        </div>
      ))}

      {tab === 'prescriptions' && (!bundle.access.canRx ? <EmptyState title={t.restrictedAccess} /> : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {bundle.prescriptions.length === 0 ? <div className="p-8 text-xs text-slate-500 text-center">{t.noData}</div> :
            bundle.prescriptions.map((r) => (
              <div key={r.id} className="p-4 flex items-center justify-between text-sm">
                <span className="font-mono">{r.prescription_number} · {formatDateCasablanca(r.created_at, lang)}</span>
                <span className={`text-xs font-medium ${statusTone(r.status)}`}>{statusLabel(r.status, lang)}</span>
              </div>
            ))}
        </div>
      ))}

      {(tab === 'lab' || tab === 'radiology') && (!bundle.access.canExams ? <EmptyState title={t.restrictedAccess} /> : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {bundle.examinations.filter((e) => e.exam_type === (tab === 'lab' ? 'laboratory' : 'radiology')).length === 0 ? (
            <div className="p-8 text-xs text-slate-500 text-center">{t.noData}</div>
          ) : (
            bundle.examinations
              .filter((e) => e.exam_type === (tab === 'lab' ? 'laboratory' : 'radiology'))
              .map((e) => (
                <div key={e.id} className="p-4 flex items-center justify-between text-sm">
                  <div>
                    <p className="font-medium">{e.title}</p>
                    <p className="text-xs text-slate-500">{e.requested_date}</p>
                  </div>
                  <span className={`text-xs font-medium ${statusTone(e.status)}`}>{statusLabel(e.status, lang)}</span>
                </div>
              ))
          )}
        </div>
      ))}

      {tab === 'documents' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {bundle.documents.length === 0 ? <div className="p-8 text-xs text-slate-500 text-center">{t.noData}</div> :
            bundle.documents.map((d) => (
              <div key={d.id} className="p-4 flex items-center justify-between text-sm">
                <div>
                  <p className="font-medium">{d.title}</p>
                  <p className="text-xs text-slate-500">{d.doc_type} · {formatDateCasablanca(d.created_at, lang)}</p>
                </div>
                <span className={`text-xs font-medium ${statusTone(d.status)}`}>{statusLabel(d.status, lang)}</span>
              </div>
            ))}
        </div>
      )}

      {tab === 'invoices' && (!bundle.access.canInvoices ? <EmptyState title={t.restrictedAccess} /> : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {bundle.invoices.length === 0 ? <div className="p-8 text-xs text-slate-500 text-center">{t.noData}</div> :
            bundle.invoices.map((inv) => (
              <div key={inv.id} className="p-4 flex items-center justify-between text-sm">
                <div>
                  <p className="font-mono font-medium">{inv.invoice_number}</p>
                  <p className="text-xs text-slate-500">{inv.issue_date} · Reste : {formatMAD(inv.balance_centimes, lang)}</p>
                </div>
                <div className="text-end">
                  <p className="font-mono tabular-nums font-medium">{formatMAD(inv.total_centimes, lang)}</p>
                  <p className={`text-xs ${statusTone(inv.status)}`}>{statusLabel(inv.status, lang)}</p>
                </div>
              </div>
            ))}
        </div>
      ))}

      {tab === 'payments' && (!bundle.access.canInvoices ? <EmptyState title={t.restrictedAccess} /> : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {bundle.payments.length === 0 ? <div className="p-8 text-xs text-slate-500 text-center">{t.noData}</div> :
            bundle.payments.map((pay) => (
              <div key={pay.id} className="p-4 flex items-center justify-between text-sm">
                <span className="text-xs text-slate-500">{formatDateCasablanca(pay.paid_at, lang)} · {statusLabel(pay.method, lang)}</span>
                <span className="font-mono font-medium tabular-nums text-teal-700 dark:text-teal-400">{formatMAD(pay.amount_centimes, lang)}</span>
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}
