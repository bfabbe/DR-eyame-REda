import { Download, Plus, Upload } from 'lucide-react';
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { EmptyState, Modal, PageHeader, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiDownloadBlob, apiRequest } from '../lib/api';
import { translations, type Lang } from '../lib/i18n';
import type { UserSession } from '../types';

interface Medication {
  id: string;
  name: string;
  brand: string;
  generic_name: string;
  active_ingredient: string;
  form: string;
  strength: string;
  packaging: string;
  notes: string;
}

export function MedicationsPage({ user, lang }: { user: UserSession; lang: Lang }) {
  const t = translations[lang];
  const [items, setItems] = useState<Medication[]>([]);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({ name: '', brand: '', genericName: '', activeIngredient: '', form: '', strength: '', packaging: '', notes: '' });
  const canWrite = user.permissions.includes('prescriptions:write');

  const load = useCallback(async () => {
    const res = await apiRequest<{ items: Medication[] }>(`/api/medications?search=${encodeURIComponent(search)}`);
    setItems(res.items);
  }, [search]);

  useEffect(() => {
    const timer = setTimeout(load, 180);
    return () => clearTimeout(timer);
  }, [load]);

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/medications', { method: 'POST', body: JSON.stringify(form) });
    setModalOpen(false);
    setForm({ name: '', brand: '', genericName: '', activeIngredient: '', form: '', strength: '', packaging: '', notes: '' });
    load();
  };

  const handleExport = async () => {
    const blob = await apiDownloadBlob('/api/medications/export');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'catalogue_medicaments_eyame_reda.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/).filter(Boolean).slice(1);
    const rows = lines
      .map((line) => line.split(',').map((s) => s.replace(/^"|"$/g, '').trim()))
      .filter((cols) => cols[0])
      .map((cols) => ({
        name: cols[0],
        brand: cols[1] || '',
        genericName: cols[2] || '',
        activeIngredient: cols[3] || '',
        form: cols[4] || '',
        strength: cols[5] || '',
        packaging: cols[6] || '',
      }));
    if (rows.length > 0) {
      await apiRequest('/api/medications/import', { method: 'POST', body: JSON.stringify({ rows }) });
      load();
    }
    e.target.value = '';
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.medications}
        subtitle="Catalogue personnel du cabinet — import CSV prêt pour le référentiel marocain officiel."
        actions={
          <>
            <button type="button" onClick={handleExport} className={btnSecondaryCls}>
              <Download className="w-4 h-4" />
              {t.exportCsv}
            </button>
            {canWrite && (
              <>
                <label className={btnSecondaryCls}>
                  <Upload className="w-4 h-4" />
                  {t.importCsv}
                  <input type="file" accept=".csv" className="hidden" onChange={handleImport} />
                </label>
                <button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}>
                  <Plus className="w-4 h-4" />
                  {t.add}
                </button>
              </>
            )}
          </>
        }
      />

      <input
        className={`${inputCls} max-w-md`}
        placeholder="Rechercher par nom, DCI, principe actif..."
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />

      {items.length === 0 ? (
        <EmptyState
          title="Catalogue vide"
          description="Ajoutez des médicaments manuellement ou importez un fichier CSV vérifié. Aucun médicament fictif n’est pré-enregistré."
        />
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">Nom</th>
                <th className="px-4 py-3 text-start font-medium">DCI</th>
                <th className="px-4 py-3 text-start font-medium">Forme</th>
                <th className="px-4 py-3 text-start font-medium">Dosage</th>
                <th className="px-4 py-3 text-start font-medium">Conditionnement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((m) => (
                <tr key={m.id}>
                  <td className="px-4 py-3 font-medium">{m.name}</td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{m.generic_name || '—'}</td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{m.form || '—'}</td>
                  <td className="px-4 py-3 font-mono text-xs">{m.strength || '—'}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{m.packaging || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={modalOpen} title="Ajouter un médicament" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleAdd} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label className={labelCls}>Nom commercial *</label><input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></div>
            <div><label className={labelCls}>Marque / Laboratoire</label><input className={inputCls} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} /></div>
            <div><label className={labelCls}>DCI (nom générique)</label><input className={inputCls} value={form.genericName} onChange={(e) => setForm({ ...form, genericName: e.target.value })} /></div>
            <div><label className={labelCls}>Principe actif</label><input className={inputCls} value={form.activeIngredient} onChange={(e) => setForm({ ...form, activeIngredient: e.target.value })} /></div>
            <div><label className={labelCls}>Forme</label><input className={inputCls} value={form.form} onChange={(e) => setForm({ ...form, form: e.target.value })} placeholder="Comprimé, Sirop..." /></div>
            <div><label className={labelCls}>Dosage</label><input className={inputCls} value={form.strength} onChange={(e) => setForm({ ...form, strength: e.target.value })} placeholder="500 mg..." /></div>
          </div>
          <div><label className={labelCls}>Conditionnement</label><input className={inputCls} value={form.packaging} onChange={(e) => setForm({ ...form, packaging: e.target.value })} /></div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>{t.save}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
