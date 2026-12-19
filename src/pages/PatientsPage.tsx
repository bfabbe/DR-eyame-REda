import { Download, Plus, Search, AlertTriangle } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EmptyState, Modal, PageHeader, TableSkeleton, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiRequest } from '../lib/api';
import { calcAge, formatDateCasablanca } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { PatientRecord, UserSession } from '../types';

export function PatientsPage({
  user,
  lang,
  onOpenPatient,
}: {
  user: UserSession;
  lang: Lang;
  onOpenPatient: (id: string) => void;
}) {
  const t = translations[lang];
  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [insuranceFilter, setInsuranceFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState('');
  const [duplicates, setDuplicates] = useState<Array<{ id: string; patient_number: string; first_name: string; last_name: string; date_of_birth: string }>>([]);

  const canWrite = user.permissions.includes('patients:write');
  const canClinical = user.permissions.includes('clinical:write');

  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    dateOfBirth: '',
    gender: 'M' as 'M' | 'F',
    phone: '',
    email: '',
    address: '',
    city: '',
    cin: '',
    insuranceType: 'NONE',
    insuranceNumber: '',
    bloodGroup: '',
    emergencyName: '',
    emergencyPhone: '',
    emergencyRelationship: '',
    notesAdmin: '',
    allergiesText: '',
    conditionsText: '',
    currentMedications: '',
    notesClinical: '',
  });

  const loadPatients = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        search,
        insurance: insuranceFilter,
        pageSize: '50',
      });
      const res = await apiRequest<{ items: PatientRecord[]; total: number }>(`/api/patients?${qs}`);
      setPatients(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur');
    } finally {
      setLoading(false);
    }
  }, [search, insuranceFilter]);

  useEffect(() => {
    const timer = setTimeout(loadPatients, 180);
    return () => clearTimeout(timer);
  }, [loadPatients]);

  useEffect(() => {
    if (!modalOpen || (!form.lastName && !form.phone)) {
      setDuplicates([]);
      return;
    }
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({
        firstName: form.firstName,
        lastName: form.lastName,
        dateOfBirth: form.dateOfBirth,
        phone: form.phone,
      });
      apiRequest<{ matches: typeof duplicates }>(`/api/patients/duplicates?${qs}`)
        .then((r) => setDuplicates(r.matches))
        .catch(() => setDuplicates([]));
    }, 300);
    return () => clearTimeout(timer);
  }, [modalOpen, form.firstName, form.lastName, form.dateOfBirth, form.phone]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const created = await apiRequest<PatientRecord>('/api/patients', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setModalOpen(false);
      setForm({
        firstName: '', lastName: '', dateOfBirth: '', gender: 'M', phone: '', email: '',
        address: '', city: '', cin: '', insuranceType: 'NONE', insuranceNumber: '', bloodGroup: '',
        emergencyName: '', emergencyPhone: '', emergencyRelationship: '', notesAdmin: '',
        allergiesText: '', conditionsText: '', currentMedications: '', notesClinical: '',
      });
      await loadPatients();
      onOpenPatient(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création');
    }
  };

  const handleExportCsv = () => {
    const headers = ['ID Patient', 'Nom', 'Prénom', 'Sexe', 'Date de naissance', 'Téléphone', 'Ville', 'Couverture'];
    const escape = (v: string) => `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
    const rows = patients.map((p) =>
      [p.patient_number, p.last_name, p.first_name, p.gender, p.date_of_birth, p.phone, p.city, p.insurance_type].map(escape).join(',')
    );
    const blob = new Blob([[headers.map(escape).join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'patients_dr_eyame_reda.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.patients}
        subtitle={`${total} ${lang === 'ar' ? 'ملف مسجل' : lang === 'en' ? 'registered records' : 'dossiers actifs'}`}
        actions={
          <>
            <button type="button" onClick={handleExportCsv} className={btnSecondaryCls}>
              <Download className="w-4 h-4" />
              {t.exportCsv}
            </button>
            {canWrite && (
              <button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}>
                <Plus className="w-4 h-4" />
                {t.quickActions.addPatient}
              </button>
            )}
          </>
        }
      />

      {/* Search & Insurance Filter */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
          <input
            className={`${inputCls} ps-9`}
            placeholder={lang === 'ar' ? 'ابحث بالاسم، رقم الملف، الهاتف...' : lang === 'en' ? 'Search by name, patient ID, phone...' : 'Rechercher par nom, ID patient, téléphone...'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          className={`${inputCls} sm:w-48`}
          value={insuranceFilter}
          onChange={(e) => setInsuranceFilter(e.target.value)}
        >
          <option value="ALL">{lang === 'ar' ? 'كل التغطيات' : lang === 'en' ? 'All insurance' : 'Toutes couvertures'}</option>
          <option value="AMO">AMO</option>
          <option value="CNSS">CNSS</option>
          <option value="CNOPS">CNOPS</option>
          <option value="PRIVATE">{lang === 'en' ? 'Private' : 'Privée'}</option>
          <option value="MUTUAL">{lang === 'en' ? 'Mutual' : 'Mutuelle'}</option>
          <option value="NONE">{lang === 'en' ? 'Uninsured' : 'Sans couverture'}</option>
        </select>
      </div>

      {loading ? (
        <TableSkeleton rows={6} cols={6} />
      ) : patients.length === 0 ? (
        <EmptyState
          title={t.noData}
          description={
            lang === 'ar'
              ? 'أضف أول مريض لبدء إدارة الملفات الطبية.'
              : lang === 'en'
              ? 'Register your first patient to start managing records.'
              : 'Enregistrez votre premier patient pour constituer la base du cabinet.'
          }
          action={
            canWrite && (
              <button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}>
                <Plus className="w-4 h-4" />
                {t.quickActions.addPatient}
              </button>
            )
          }
        />
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-sm text-start">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3 text-start font-medium">ID</th>
                <th className="px-4 py-3 text-start font-medium">{t.fullName}</th>
                <th className="px-4 py-3 text-start font-medium">{lang === 'ar' ? 'العمر / الجنس' : lang === 'en' ? 'Age / Sex' : 'Âge / Sexe'}</th>
                <th className="px-4 py-3 text-start font-medium">{lang === 'ar' ? 'الهاتف' : lang === 'en' ? 'Phone' : 'Téléphone'}</th>
                <th className="px-4 py-3 text-start font-medium">{lang === 'ar' ? 'التغطية' : lang === 'en' ? 'Insurance' : 'Couverture'}</th>
                <th className="px-4 py-3 text-start font-medium">{lang === 'ar' ? 'آخر زيارة' : lang === 'en' ? 'Last visit' : 'Dernière visite'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {patients.map((p) => (
                <tr
                  key={p.id}
                  onClick={() => onOpenPatient(p.id)}
                  className="hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer transition-colors"
                >
                  <td className="px-4 py-3 font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                    {p.patient_number}
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                    <div className="flex items-center gap-2">
                      <span>{p.last_name.toUpperCase()} {p.first_name}</span>
                      {(p.allergyCount || 0) > 0 && (
                        <span className="text-xs text-rose-600 dark:text-rose-400 font-normal">
                          · {p.allergyCount} allergie{(p.allergyCount || 0) > 1 ? 's' : ''}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                    {calcAge(p.date_of_birth)} ans · {p.gender}
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300 font-mono text-xs tabular-nums whitespace-nowrap">
                    {p.phone || '—'}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    {p.insurance_type === 'NONE' ? '—' : p.insurance_type}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                    {p.last_visit_at ? formatDateCasablanca(p.last_visit_at, lang) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Registration Modal */}
      <Modal
        open={modalOpen}
        title={t.quickActions.addPatient}
        onClose={() => setModalOpen(false)}
        maxWidth="max-w-3xl"
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          {error && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          {duplicates.length > 0 && (
            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 flex gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Doublons potentiels détectés :</p>
                {duplicates.map((d) => (
                  <p key={d.id} className="mt-0.5 font-mono">
                    {d.patient_number} · {d.last_name} {d.first_name} ({d.date_of_birth})
                  </p>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Nom *</label>
              <input className={inputCls} value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} required />
            </div>
            <div>
              <label className={labelCls}>Prénom *</label>
              <input className={inputCls} value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} required />
            </div>
            <div>
              <label className={labelCls}>Date de naissance *</label>
              <input className={inputCls} type="date" value={form.dateOfBirth} onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })} required />
            </div>
            <div>
              <label className={labelCls}>Sexe *</label>
              <select className={inputCls} value={form.gender} onChange={(e) => setForm({ ...form, gender: e.target.value as 'M' | 'F' })}>
                <option value="M">Masculin (M)</option>
                <option value="F">Féminin (F)</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Téléphone</label>
              <input className={inputCls} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+212 6..." />
            </div>
            <div>
              <label className={labelCls}>Email</label>
              <input className={inputCls} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Adresse</label>
              <input className={inputCls} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Ville</label>
              <input className={inputCls} value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Couverture médicale</label>
              <select className={inputCls} value={form.insuranceType} onChange={(e) => setForm({ ...form, insuranceType: e.target.value })}>
                <option value="NONE">Aucune</option>
                <option value="AMO">AMO</option>
                <option value="CNSS">CNSS</option>
                <option value="CNOPS">CNOPS</option>
                <option value="PRIVATE">Assurance privée</option>
                <option value="MUTUAL">Mutuelle</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>N° d’immatriculation</label>
              <input className={inputCls} value={form.insuranceNumber} onChange={(e) => setForm({ ...form, insuranceNumber: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>CIN (optionnel, si justifié)</label>
              <input className={inputCls} value={form.cin} onChange={(e) => setForm({ ...form, cin: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Groupe sanguin</label>
              <input className={inputCls} value={form.bloodGroup} onChange={(e) => setForm({ ...form, bloodGroup: e.target.value })} placeholder="O+, A+..." />
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Contact d’urgence</label>
              <input className={inputCls} value={form.emergencyName} onChange={(e) => setForm({ ...form, emergencyName: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Lien</label>
              <input className={inputCls} value={form.emergencyRelationship} onChange={(e) => setForm({ ...form, emergencyRelationship: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Tél. urgence</label>
              <input className={inputCls} value={form.emergencyPhone} onChange={(e) => setForm({ ...form, emergencyPhone: e.target.value })} />
            </div>
          </div>

          {canClinical && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-4">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Informations médicales initiales (confidentielles)
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className={labelCls}>Allergies (séparées par virgules)</label>
                  <input className={inputCls} value={form.allergiesText} onChange={(e) => setForm({ ...form, allergiesText: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Pathologies chroniques</label>
                  <input className={inputCls} value={form.conditionsText} onChange={(e) => setForm({ ...form, conditionsText: e.target.value })} />
                </div>
              </div>
              <div>
                <label className={labelCls}>Traitements en cours</label>
                <input className={inputCls} value={form.currentMedications} onChange={(e) => setForm({ ...form, currentMedications: e.target.value })} />
              </div>
            </div>
          )}

          <div>
            <label className={labelCls}>Notes administratives</label>
            <textarea className={inputCls} rows={2} value={form.notesAdmin} onChange={(e) => setForm({ ...form, notesAdmin: e.target.value })} />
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
