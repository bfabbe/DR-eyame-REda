import { Download, Plus, Printer, Upload } from 'lucide-react';
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { EmptyState, Modal, PageHeader, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiDownloadBlob, apiRequest } from '../lib/api';
import { formatDateCasablanca, statusLabel, statusTone } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { ClinicSettings, PatientRecord } from '../types';

interface DocRow {
  id: string;
  title: string;
  doc_type: string;
  language: 'fr' | 'ar' | 'en';
  body_content: string;
  original_filename: string | null;
  storage_key: string | null;
  status: string;
  is_confidential: number;
  first_name: string | null;
  last_name: string | null;
  created_at: string;
}

export function DocumentsPage({ clinic, lang }: { clinic: ClinicSettings | null; lang: Lang }) {
  const t = translations[lang];
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [patients, setPatients] = useState<PatientRecord[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [printDoc, setPrintDoc] = useState<DocRow | null>(null);
  const [form, setForm] = useState({
    patientId: '',
    docType: 'certificate',
    title: 'Certificat médical',
    language: 'fr' as 'fr' | 'ar',
    bodyContent: '',
    isConfidential: false,
  });

  const load = useCallback(async () => {
    const res = await apiRequest<{ items: DocRow[] }>('/api/documents');
    setDocs(res.items);
  }, []);

  useEffect(() => {
    load();
    apiRequest<{ items: PatientRecord[] }>('/api/patients?pageSize=100').then((r) => setPatients(r.items)).catch(() => {});
  }, [load]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/documents', { method: 'POST', body: JSON.stringify(form) });
    setModalOpen(false);
    setForm({ patientId: '', docType: 'certificate', title: 'Certificat médical', language: 'fr', bodyContent: '', isConfidential: false });
    load();
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const base64 = String(reader.result || '').split(',')[1] || '';
      await apiRequest('/api/documents/upload', {
        method: 'POST',
        body: JSON.stringify({
          title: file.name,
          filename: file.name,
          mimeType: file.type || 'application/octet-stream',
          base64Content: base64,
          docType: 'attachment',
          isConfidential: true,
        }),
      });
      load();
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleDownload = async (doc: DocRow) => {
    const blob = await apiDownloadBlob(`/api/documents/${doc.id}/download`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = doc.original_filename || `${doc.title}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.documents}
        subtitle="Certificats, lettres d’orientation, demandes d’examens et stockage privé (compatible R2)."
        actions={
          <>
            <label className={btnSecondaryCls}>
              <Upload className="w-4 h-4" />
              Importer un fichier
              <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.txt" className="hidden" onChange={handleFileUpload} />
            </label>
            <button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}>
              <Plus className="w-4 h-4" />
              Nouveau document
            </button>
          </>
        }
      />

      {printDoc && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 overflow-y-auto p-6 flex items-start justify-center">
          <div
            dir={printDoc.language === 'ar' ? 'rtl' : 'ltr'}
            className="print-sheet w-full max-w-[210mm] min-h-[250mm] bg-white text-slate-900 rounded-xl p-12 flex flex-col justify-between"
          >
            <div>
              <header className="flex items-start justify-between border-b-2 border-[#0B2545] pb-5 mb-8">
                <div>
                  <h2 className="text-2xl font-bold text-[#0B2545]">
                    {printDoc.language === 'ar' ? 'د. أيام رضا' : 'Dr. Eyame Reda'}
                  </h2>
                  <p className="text-sm text-teal-700 font-medium">{printDoc.language === 'ar' ? 'طبيب عام' : clinic?.specialty || 'Médecin généraliste'}</p>
                  {clinic?.address && <p className="text-xs text-slate-500 mt-1">{clinic.address} {clinic.city}</p>}
                </div>
                <p className="text-xs text-slate-500 tabular-nums">{formatDateCasablanca(printDoc.created_at, printDoc.language)}</p>
              </header>
              <h3 className="text-lg font-bold text-center text-[#0B2545] mb-8">{printDoc.title}</h3>
              {printDoc.last_name && (
                <p className="text-sm mb-4">
                  <strong>{printDoc.language === 'ar' ? 'المعني بالأمر :' : 'Patient :'}</strong> {printDoc.last_name} {printDoc.first_name}
                </p>
              )}
              <div className="text-sm leading-loose whitespace-pre-wrap">{printDoc.body_content}</div>
            </div>
            <footer className="pt-14 flex justify-end">
              <div className="text-center border-t border-slate-300 pt-2 w-52 text-xs text-slate-600">
                {printDoc.language === 'ar' ? 'توقيع وخاتم الطبيب' : 'Signature & Cachet'}<br />
                <strong>Dr. Eyame Reda</strong>
              </div>
            </footer>
            <div className="flex justify-end gap-2 mt-6 no-print">
              <button type="button" onClick={() => setPrintDoc(null)} className={btnSecondaryCls}>{t.close}</button>
              <button type="button" onClick={() => window.print()} className={btnPrimaryCls}>
                <Printer className="w-4 h-4" />
                {t.print}
              </button>
            </div>
          </div>
        </div>
      )}

      {docs.length === 0 ? (
        <EmptyState title={t.noData} />
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {docs.map((d) => (
            <div key={d.id} className="p-4 flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-white">{d.title}</p>
                <p className="text-xs text-slate-500">
                  {d.doc_type}{d.last_name ? ` · ${d.last_name} ${d.first_name}` : ''} · {formatDateCasablanca(d.created_at, lang)} ·{' '}
                  <span className={statusTone(d.status)}>{statusLabel(d.status, lang)}</span>
                </p>
              </div>
              <div className="flex gap-2">
                {d.storage_key ? (
                  <button type="button" onClick={() => handleDownload(d)} className={btnSecondaryCls}>
                    <Download className="w-3.5 h-3.5" />
                    {t.download}
                  </button>
                ) : (
                  <button type="button" onClick={() => setPrintDoc(d)} className={btnSecondaryCls}>
                    <Printer className="w-3.5 h-3.5" />
                    A4 / PDF
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={modalOpen} title="Nouveau document médical" onClose={() => setModalOpen(false)} maxWidth="max-w-2xl">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Type de document</label>
              <select className={inputCls} value={form.docType} onChange={(e) => setForm({ ...form, docType: e.target.value })}>
                <option value="certificate">Certificat médical</option>
                <option value="referral">Lettre d’orientation</option>
                <option value="lab_request">Demande d’analyses</option>
                <option value="radiology_request">Demande de radiologie</option>
                <option value="report">Rapport médical</option>
                <option value="consultation_summary">Résumé de consultation</option>
                <option value="admin_certificate">Certificat administratif</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Langue</label>
              <select className={inputCls} value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value as 'fr' | 'ar' })}>
                <option value="fr">Français</option>
                <option value="ar">العربية (RTL)</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Patient</label>
              <select className={inputCls} value={form.patientId} onChange={(e) => setForm({ ...form, patientId: e.target.value })}>
                <option value="">Aucun patient lié</option>
                {patients.map((p) => <option key={p.id} value={p.id}>{p.last_name} {p.first_name}</option>)}
              </select>
            </div>
            <div>
              <label className={labelCls}>Titre *</label>
              <input className={inputCls} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
            </div>
          </div>
          <div>
            <label className={labelCls}>Contenu du document</label>
            <textarea
              dir={form.language === 'ar' ? 'rtl' : 'ltr'}
              className={inputCls}
              rows={7}
              value={form.bodyContent}
              onChange={(e) => setForm({ ...form, bodyContent: e.target.value })}
              required
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={form.isConfidential} onChange={(e) => setForm({ ...form, isConfidential: e.target.checked })} />
            Document médical confidentiel (accès médecin uniquement)
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>{t.save}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
