import { Check, Download, Plus, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EmptyState, Modal, PageHeader, btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiDownloadBlob, apiRequest } from '../lib/api';
import { formatDateTimeCasablanca, parseMadToCentimes, statusLabel, statusTone } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { ClinicSettings, UserSession } from '../types';

export function StaffPage({ user, lang }: { user: UserSession; lang: Lang }) {
  const t = translations[lang];
  const [staff, setStaff] = useState<Array<{ id: string; full_name: string; username: string; email: string; role_code: string; status: string; last_login_at: string | null }>>([]);
  const [perms, setPerms] = useState<Array<{ code: string; category: string; description: string }>>([]);
  const [matrix, setMatrix] = useState<Array<{ role_code: string; permission_code: string; allowed: number }>>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({ fullName: '', username: '', email: '', title: 'Secrétaire médicale', roleCode: 'SECRETARY', password: '' });
  const canManage = user.permissions.includes('staff:manage');
  const isDoctor = user.roleCode === 'DOCTOR';

  const load = useCallback(async () => {
    if (!canManage) return;
    const [s, m] = await Promise.all([
      apiRequest<{ items: typeof staff }>('/api/staff'),
      apiRequest<{ permissions: typeof perms; matrix: typeof matrix }>('/api/permissions/matrix'),
    ]);
    setStaff(s.items);
    setPerms(m.permissions);
    setMatrix(m.matrix);
  }, [canManage]);

  useEffect(() => { load(); }, [load]);
  if (!canManage) return <EmptyState title={t.restrictedAccess} />;

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/staff', { method: 'POST', body: JSON.stringify(form) });
    setModalOpen(false);
    setForm({ fullName: '', username: '', email: '', title: 'Secrétaire médicale', roleCode: 'SECRETARY', password: '' });
    load();
  };

  const toggleStatus = async (id: string, current: string) => {
    await apiRequest(`/api/staff/${id}`, { method: 'PUT', body: JSON.stringify({ status: current === 'active' ? 'inactive' : 'active' }) });
    load();
  };

  const isAllowed = (role: string, code: string) =>
    matrix.some((r) => r.role_code === role && r.permission_code === code && r.allowed === 1);

  const togglePerm = async (roleCode: 'SECRETARY' | 'ADMINISTRATOR', permissionCode: string, current: boolean) => {
    if (!isDoctor) return;
    await apiRequest('/api/permissions/matrix', {
      method: 'PUT',
      body: JSON.stringify({ roleCode, permissionCode, allowed: !current }),
    });
    load();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.nav.staff}
        subtitle="Comptes utilisateurs, rôles et matrice des permissions appliquée côté serveur."
        actions={<button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}><Plus className="w-4 h-4" />Ajouter un membre</button>}
      />

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
            <tr>
              <th className="px-4 py-3 text-start font-medium">Nom</th>
              <th className="px-4 py-3 text-start font-medium">Identifiant / Email</th>
              <th className="px-4 py-3 text-start font-medium">Rôle</th>
              <th className="px-4 py-3 text-start font-medium">Statut</th>
              <th className="px-4 py-3 text-end font-medium">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {staff.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3 font-medium">{u.full_name}</td>
                <td className="px-4 py-3 text-xs font-mono text-slate-500">{u.username} · {u.email}</td>
                <td className="px-4 py-3 text-xs">{u.role_code}</td>
                <td className={`px-4 py-3 text-xs font-medium ${statusTone(u.status)}`}>{statusLabel(u.status, lang)}</td>
                <td className="px-4 py-3 text-end">
                  {u.id !== user.id && (
                    <button type="button" onClick={() => toggleStatus(u.id, u.status)} className="text-xs px-2 py-1 rounded border border-slate-200 dark:border-slate-700 cursor-pointer">
                      {u.status === 'active' ? 'Désactiver' : 'Activer'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Permission Matrix */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800">
          <h2 className="text-sm font-semibold">Matrice des permissions</h2>
          <p className="text-xs text-slate-500 mt-0.5">Par défaut, la secrétaire n’a pas accès aux notes cliniques, diagnostics ni ordonnances.</p>
        </div>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
            <tr>
              <th className="px-4 py-2.5 text-start font-medium">Permission</th>
              <th className="px-4 py-2.5 text-center font-medium">DOCTOR</th>
              <th className="px-4 py-2.5 text-center font-medium">SECRETARY</th>
              <th className="px-4 py-2.5 text-center font-medium">ADMINISTRATOR</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {perms.map((p) => {
              const sec = isAllowed('SECRETARY', p.code);
              const adm = isAllowed('ADMINISTRATOR', p.code);
              return (
                <tr key={p.code}>
                  <td className="px-4 py-2.5">
                    <span className="font-medium text-slate-900 dark:text-slate-100">{p.description}</span>
                    <span className="ms-2 font-mono text-slate-400">{p.code}</span>
                  </td>
                  <td className="px-4 py-2.5 text-center text-teal-600"><Check className="w-4 h-4 mx-auto" /></td>
                  <td className="px-4 py-2.5 text-center">
                    <input type="checkbox" checked={sec} disabled={!isDoctor} onChange={() => togglePerm('SECRETARY', p.code, sec)} className="rounded text-teal-600 cursor-pointer" />
                  </td>
                  <td className="px-4 py-2.5 text-center">
                    <input type="checkbox" checked={adm} disabled={!isDoctor} onChange={() => togglePerm('ADMINISTRATOR', p.code, adm)} className="rounded text-teal-600 cursor-pointer" />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <Modal open={modalOpen} title="Nouveau compte utilisateur" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label className={labelCls}>Nom complet *</label><input className={inputCls} value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} required /></div>
            <div><label className={labelCls}>Identifiant *</label><input className={inputCls} value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required pattern="[a-zA-Z0-9._-]+" /></div>
            <div><label className={labelCls}>Email *</label><input type="email" className={inputCls} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></div>
            <div>
              <label className={labelCls}>Rôle *</label>
              <select className={inputCls} value={form.roleCode} onChange={(e) => setForm({ ...form, roleCode: e.target.value })}>
                <option value="SECRETARY">Secrétaire médicale</option>
                <option value="ADMINISTRATOR">Administrateur</option>
                <option value="DOCTOR">Médecin</option>
              </select>
            </div>
          </div>
          <div><label className={labelCls}>Mot de passe initial (min. 8 caractères) *</label><input type="password" minLength={8} className={inputCls} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className={btnSecondaryCls}>{t.cancel}</button>
            <button type="submit" className={btnPrimaryCls}>{t.save}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export function InventoryPage({ user, lang }: { user: UserSession; lang: Lang }) {
  const t = translations[lang];
  const [items, setItems] = useState<Array<{ id: string; name: string; category: string; quantity: number; min_threshold: number; unit: string; expiry_date: string }>>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({ name: '', category: 'consumable', quantity: 0, minThreshold: 5, unit: 'unité', expiryDate: '', supplierName: '' });
  const canManage = user.permissions.includes('inventory:manage');

  const load = useCallback(() => {
    if (canManage) apiRequest<{ items: typeof items }>('/api/inventory').then((r) => setItems(r.items)).catch(() => {});
  }, [canManage]);

  useEffect(() => { load(); }, [load]);
  if (!canManage) return <EmptyState title={t.restrictedAccess} />;

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/inventory', { method: 'POST', body: JSON.stringify(form) });
    setModalOpen(false);
    setForm({ name: '', category: 'consumable', quantity: 0, minThreshold: 5, unit: 'unité', expiryDate: '', supplierName: '' });
    load();
  };

  const adjustQty = async (id: string, next: number) => {
    await apiRequest(`/api/inventory/${id}`, { method: 'PUT', body: JSON.stringify({ quantity: Math.max(0, next) }) });
    load();
  };

  return (
    <div className="space-y-5">
      <PageHeader title={t.nav.inventory} subtitle="Suivi des consommables médicaux et alertes de stock bas." actions={<button type="button" onClick={() => setModalOpen(true)} className={btnPrimaryCls}><Plus className="w-4 h-4" />{t.add}</button>} />
      {items.length === 0 ? <EmptyState title={t.noData} /> : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start font-medium">Article</th>
                <th className="px-4 py-3 text-start font-medium">Catégorie</th>
                <th className="px-4 py-3 text-end font-medium">Stock</th>
                <th className="px-4 py-3 text-start font-medium">Péremption</th>
                <th className="px-4 py-3 text-end font-medium">Ajuster</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((it) => (
                <tr key={it.id}>
                  <td className="px-4 py-3 font-medium">
                    {it.name}
                    {it.quantity <= it.min_threshold && <span className="ms-2 text-xs text-rose-600">· Stock bas</span>}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">{it.category}</td>
                  <td className="px-4 py-3 text-end font-mono tabular-nums">{it.quantity} {it.unit}</td>
                  <td className="px-4 py-3 text-xs tabular-nums">{it.expiry_date || '—'}</td>
                  <td className="px-4 py-3 text-end space-x-1">
                    <button type="button" onClick={() => adjustQty(it.id, it.quantity - 1)} className="px-2 py-0.5 border border-slate-300 dark:border-slate-700 rounded cursor-pointer">-</button>
                    <button type="button" onClick={() => adjustQty(it.id, it.quantity + 1)} className="px-2 py-0.5 border border-slate-300 dark:border-slate-700 rounded cursor-pointer">+</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Modal open={modalOpen} title="Nouvel article" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleAdd} className="space-y-4">
          <div><label className={labelCls}>Nom *</label><input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></div>
          <div className="grid grid-cols-3 gap-3">
            <div><label className={labelCls}>Quantité</label><input type="number" className={inputCls} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: Number(e.target.value) })} /></div>
            <div><label className={labelCls}>Seuil min.</label><input type="number" className={inputCls} value={form.minThreshold} onChange={(e) => setForm({ ...form, minThreshold: Number(e.target.value) })} /></div>
            <div><label className={labelCls}>Unité</label><input className={inputCls} value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></div>
          </div>
          <div><label className={labelCls}>Date de péremption</label><input type="date" className={inputCls} value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} /></div>
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setModalOpen(false)} className={btnSecondaryCls}>{t.cancel}</button><button type="submit" className={btnPrimaryCls}>{t.save}</button></div>
        </form>
      </Modal>
    </div>
  );
}

export function NotificationsPage({ lang }: { lang: Lang }) {
  const t = translations[lang];
  const [items, setItems] = useState<Array<{ id: string; title: string; message: string; category: string; is_read: number; created_at: string }>>([]);

  const load = useCallback(() => {
    apiRequest<{ items: typeof items }>('/api/notifications').then((r) => setItems(r.items)).catch(() => {});
  }, []);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.notifications}
        actions={<button type="button" onClick={async () => { await apiRequest('/api/notifications/read-all', { method: 'POST' }); load(); }} className={btnSecondaryCls}>Tout marquer comme lu</button>}
      />
      {items.length === 0 ? <EmptyState title={t.noData} /> : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {items.map((n) => (
            <div key={n.id} className="p-4 flex justify-between gap-4">
              <div>
                <p className={`text-sm ${n.is_read ? 'text-slate-600 dark:text-slate-400' : 'font-semibold text-slate-900 dark:text-white'}`}>{n.title}</p>
                <p className="text-xs text-slate-500 mt-0.5">{n.message}</p>
              </div>
              <span className="text-xs text-slate-400 tabular-nums shrink-0">{formatDateTimeCasablanca(n.created_at, lang)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function BackupPage({ user, lang }: { user: UserSession; lang: Lang }) {
  const t = translations[lang];
  const [backups, setBackups] = useState<Array<{ id: string; label: string; size_bytes: number; checksum_sha256: string; encrypted: number; created_at: string }>>([]);
  const [verifyMsg, setVerifyMsg] = useState('');
  const canManage = user.permissions.includes('backup:manage');

  const load = useCallback(() => {
    if (canManage) apiRequest<{ items: typeof backups }>('/api/backups').then((r) => setBackups(r.items)).catch(() => {});
  }, [canManage]);

  useEffect(() => { load(); }, [load]);
  if (!canManage) return <EmptyState title={t.restrictedAccess} />;

  const createBackup = async () => {
    setVerifyMsg('');
    await apiRequest('/api/backups', { method: 'POST', body: JSON.stringify({}) });
    load();
  };

  const verify = async (id: string) => {
    const res = await apiRequest<{ valid: boolean }>(`/api/backups/${id}/verify`, { method: 'POST' });
    setVerifyMsg(res.valid ? 'Intégrité SHA-256 confirmée.' : 'Alerte : empreinte SHA-256 non conforme.');
  };

  const download = async (id: string, label: string) => {
    const blob = await apiDownloadBlob(`/api/backups/${id}/download`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${label.replace(/\s+/g, '_')}.bak`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t.nav.backup}
        subtitle="Sauvegardes intégrales avec contrôle SHA-256 et chiffrement AES-256-GCM (lorsque BACKUP_ENCRYPTION_KEY est défini)."
        actions={<button type="button" onClick={createBackup} className={btnPrimaryCls}><Plus className="w-4 h-4" />Créer une sauvegarde</button>}
      />
      {verifyMsg && <div className="p-3 rounded-lg bg-teal-50 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800 text-xs text-teal-800 dark:text-teal-200">{verifyMsg}</div>}
      {backups.length === 0 ? <EmptyState title={t.noData} /> : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
          {backups.map((b) => (
            <div key={b.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">{b.label} · {b.encrypted ? 'Chiffrée' : 'Non chiffrée'}</p>
                <p className="text-xs text-slate-500 font-mono tabular-nums">{formatDateTimeCasablanca(b.created_at, lang)} · {(b.size_bytes / 1024).toFixed(1)} Ko · {b.checksum_sha256.slice(0, 14)}...</p>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => verify(b.id)} className={btnSecondaryCls}>Vérifier</button>
                <button type="button" onClick={() => download(b.id, b.label)} className={btnSecondaryCls}><Download className="w-3.5 h-3.5" />{t.download}</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SecurityAuditPage({ user, lang }: { user: UserSession; lang: Lang }) {
  const t = translations[lang];
  const [logs, setLogs] = useState<Array<{ id: string; user_name: string; role_code: string; action: string; entity_type: string; created_at: string }>>([]);
  const [sessions, setSessions] = useState<Array<{ id: string; full_name: string; device_label: string; ip_address: string; expires_at: string; revoked_at: string | null }>>([]);
  const [aiStatus, setAiStatus] = useState<{ status: string; message: string } | null>(null);
  const canRead = user.permissions.includes('audit:read');

  const load = useCallback(() => {
    if (!canRead) return;
    apiRequest<{ items: typeof logs }>('/api/audit').then((r) => setLogs(r.items)).catch(() => {});
    apiRequest<{ items: typeof sessions }>('/api/sessions').then((r) => setSessions(r.items)).catch(() => {});
    apiRequest<{ status: string; message: string }>('/api/ai/status').then(setAiStatus).catch(() => {});
  }, [canRead]);

  useEffect(() => { load(); }, [load]);
  if (!canRead) return <EmptyState title={t.restrictedAccess} />;

  return (
    <div className="space-y-6">
      <PageHeader title={t.nav.security} subtitle="Journal d’audit immuable, sessions actives et état de conformité loi 09-08 / CNDP." />

      {aiStatus && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex gap-3 text-xs text-slate-600 dark:text-slate-300">
          <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-slate-900 dark:text-white">Assistant IA (Optionnel — Non configuré)</p>
            <p className="mt-1">{aiStatus.message}</p>
          </div>
        </div>
      )}

      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 font-semibold text-sm">Sessions & Appareils</div>
        <table className="w-full text-xs">
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {sessions.map((s) => (
              <tr key={s.id}>
                <td className="px-4 py-2.5 font-medium">{s.full_name}</td>
                <td className="px-4 py-2.5 text-slate-500 truncate max-w-xs">{s.device_label}</td>
                <td className="px-4 py-2.5 font-mono text-slate-500">{s.ip_address || '—'}</td>
                <td className="px-4 py-2.5 text-end">
                  {s.revoked_at ? (
                    <span className="text-slate-400">Révoquée</span>
                  ) : (
                    <button
                      type="button"
                      onClick={async () => { await apiRequest(`/api/sessions/${s.id}/revoke`, { method: 'POST' }); load(); }}
                      className="text-rose-600 hover:underline cursor-pointer"
                    >
                      Révoquer
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 font-semibold text-sm">Journal d’audit</div>
        <table className="w-full text-xs">
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {logs.map((l) => (
              <tr key={l.id}>
                <td className="px-4 py-2.5 tabular-nums text-slate-500 whitespace-nowrap">{formatDateTimeCasablanca(l.created_at, lang)}</td>
                <td className="px-4 py-2.5 font-medium">{l.user_name} ({l.role_code || '—'})</td>
                <td className="px-4 py-2.5 font-mono text-teal-700 dark:text-teal-400">{l.action}</td>
                <td className="px-4 py-2.5 text-slate-500">{l.entity_type}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

export function SettingsPage({
  user,
  clinic,
  lang,
  onUpdated,
}: {
  user: UserSession;
  clinic: ClinicSettings | null;
  lang: Lang;
  onUpdated: (c: ClinicSettings) => void;
}) {
  const t = translations[lang];
  const canEdit = user.permissions.includes('settings:manage');
  const [savedMsg, setSavedMsg] = useState('');
  const [form, setForm] = useState({
    name: clinic?.name || 'Cabinet Dr. Eyame Reda',
    specialty: clinic?.specialty || 'Médecine générale',
    address: clinic?.address || '',
    city: clinic?.city || '',
    phone: clinic?.phone || '',
    email: clinic?.email || '',
    inpe: clinic?.inpe || '',
    ice: clinic?.ice || '',
    orderNumber: clinic?.order_number || '',
    consultationDurationMin: clinic?.consultation_duration_min || 20,
    feeMad: String(((clinic?.default_consultation_fee_centimes || 20000) / 100).toFixed(2)),
    followupMad: String(((clinic?.followup_fee_centimes || 15000) / 100).toFixed(2)),
  });

  if (!canEdit) return <EmptyState title={t.restrictedAccess} />;

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSavedMsg('');
    const res = await apiRequest<{ clinic: ClinicSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        name: form.name,
        specialty: form.specialty,
        address: form.address,
        city: form.city,
        phone: form.phone,
        email: form.email,
        inpe: form.inpe,
        ice: form.ice,
        orderNumber: form.orderNumber,
        consultationDurationMin: form.consultationDurationMin,
        defaultConsultationFeeCentimes: parseMadToCentimes(form.feeMad),
        followupFeeCentimes: parseMadToCentimes(form.followupMad),
      }),
    });
    onUpdated(res.clinic);
    setSavedMsg('Paramètres enregistrés.');
  };

  return (
    <div className="space-y-5 max-w-3xl">
      <PageHeader title={t.nav.settings} subtitle="Informations du cabinet affichées sur les ordonnances, factures et certificats." />
      {savedMsg && <div className="p-3 rounded-lg bg-teal-50 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800 text-xs text-teal-800 dark:text-teal-200">{savedMsg}</div>}
      <form onSubmit={handleSave} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div><label className={labelCls}>Nom du cabinet</label><input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div><label className={labelCls}>Spécialité</label><input className={inputCls} value={form.specialty} onChange={(e) => setForm({ ...form, specialty: e.target.value })} /></div>
          <div><label className={labelCls}>Adresse</label><input className={inputCls} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="À renseigner" /></div>
          <div><label className={labelCls}>Ville</label><input className={inputCls} value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} placeholder="Ex. Casablanca" /></div>
          <div><label className={labelCls}>Téléphone</label><input className={inputCls} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="À renseigner" /></div>
          <div><label className={labelCls}>Email professionnel</label><input className={inputCls} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="À renseigner" /></div>
          <div><label className={labelCls}>INPE (à saisir)</label><input className={inputCls} value={form.inpe} onChange={(e) => setForm({ ...form, inpe: e.target.value })} /></div>
          <div><label className={labelCls}>ICE (à saisir)</label><input className={inputCls} value={form.ice} onChange={(e) => setForm({ ...form, ice: e.target.value })} /></div>
          <div><label className={labelCls}>Durée consultation (min)</label><input type="number" className={inputCls} value={form.consultationDurationMin} onChange={(e) => setForm({ ...form, consultationDurationMin: Number(e.target.value) })} /></div>
          <div><label className={labelCls}>Tarif consultation (MAD)</label><input type="number" step="0.01" className={inputCls} value={form.feeMad} onChange={(e) => setForm({ ...form, feeMad: e.target.value })} /></div>
          <div><label className={labelCls}>Tarif suivi (MAD)</label><input type="number" step="0.01" className={inputCls} value={form.followupMad} onChange={(e) => setForm({ ...form, followupMad: e.target.value })} /></div>
        </div>
        <div className="pt-2 flex justify-end">
          <button type="submit" className={btnPrimaryCls}>{t.save}</button>
        </div>
      </form>
      <p className="text-xs text-slate-500">
        Conformité & hors ligne : les brouillons hors ligne sont stockés localement dans IndexedDB sur cet appareil uniquement et nettoyés à la déconnexion. Le chiffrement matériel dépend du navigateur et du système d’exploitation utilisés.
      </p>
    </div>
  );
}
