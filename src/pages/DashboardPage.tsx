import {
  CalendarPlus,
  CreditCard,
  FilePlus2,
  Receipt,
  Stethoscope,
  UserPlus,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Area,
  AreaChart,
} from 'recharts';
import { EmptyState, PageHeader, btnPrimaryCls, btnSecondaryCls } from '../components/UiPrimitives';
import { apiRequest } from '../lib/api';
import { formatDateCasablanca, formatMAD, formatTimeCasablanca, statusLabel, statusTone } from '../lib/format';
import { translations, type Lang } from '../lib/i18n';
import type { RouteId, UserSession } from '../types';

interface DashboardData {
  today: string;
  kpis: {
    totalPatients: number;
    newPatientsMonth: number;
    todayAppointments: number;
    waitingPatients: number;
    completedConsultations: number;
    unpaidInvoicesCount: number;
    unpaidInvoicesCentimes: number;
    dailyRevenueCentimes: number;
    monthlyRevenueCentimes: number;
  };
  todaySchedule: Array<{
    id: string;
    start_time: string;
    duration_min: number;
    reason: string;
    status: string;
    priority: string;
    patient_id: string;
    first_name: string;
    last_name: string;
    patient_number: string;
  }>;
  waitingList: Array<{
    id: string;
    arrived_at: string;
    position: number;
    priority: string;
    status: string;
    reason_short: string;
    patient_id: string;
    first_name: string;
    last_name: string;
  }>;
  recentPatients: Array<{
    id: string;
    patient_number: string;
    first_name: string;
    last_name: string;
    phone: string;
    created_at: string;
  }>;
  recentConsultations: Array<{
    id: string;
    consulted_at: string;
    reason: string;
    diagnosis: string;
    status: string;
    patient_id: string;
    first_name: string;
    last_name: string;
  }>;
  recentActivities: Array<{
    id: string;
    user_name: string;
    action: string;
    entity_type: string;
    created_at: string;
  }>;
  notifications: Array<{
    id: string;
    category: string;
    title: string;
    message: string;
    created_at: string;
  }>;
  chartDays: Array<{
    date: string;
    revenueMad: number;
    appointments: number;
    consultations: number;
  }>;
}

export function DashboardPage({
  user,
  lang,
  onNavigate,
  onOpenPatient,
}: {
  user: UserSession;
  lang: Lang;
  onNavigate: (route: RouteId) => void;
  onOpenPatient: (id: string) => void;
}) {
  const t = translations[lang];
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    setLoading(true);
    apiRequest<DashboardData>('/api/dashboard')
      .then((res) => setData(res))
      .catch((err) => setError(err instanceof Error ? err.message : 'Erreur'))
      .finally(() => setLoading(false));
  }, []);

  const perms = new Set(user.permissions);
  const greeting =
    user.roleCode === 'DOCTOR' ? t.welcomeDoctor : `${t.welcomeUser} ${user.fullName}`;

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-14 rounded-lg bg-slate-200/70 dark:bg-slate-800 animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-24 rounded-xl bg-slate-200/70 dark:bg-slate-800 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <EmptyState
        title="Impossible de charger le tableau de bord"
        description={error || 'Vérifiez votre connexion au serveur.'}
      />
    );
  }

  const kpiCards = [
    perms.has('patients:read') && {
      label: t.kpi.totalPatients,
      value: String(data.kpis.totalPatients),
      sub: `${t.kpi.newPatientsMonth} : ${data.kpis.newPatientsMonth}`,
      onClick: () => onNavigate('patients'),
    },
    perms.has('appointments:manage') && {
      label: t.kpi.todayAppointments,
      value: String(data.kpis.todayAppointments),
      sub: `${t.kpi.waitingPatients} : ${data.kpis.waitingPatients}`,
      onClick: () => onNavigate('appointments'),
    },
    perms.has('clinical:read') && {
      label: t.kpi.completedConsultations,
      value: String(data.kpis.completedConsultations),
      sub: formatDateCasablanca(data.today, lang),
      onClick: () => onNavigate('consultations'),
    },
    (perms.has('invoices:manage') || perms.has('finance:reports')) && {
      label: perms.has('finance:reports') ? t.kpi.monthlyRevenue : t.kpi.dailyRevenue,
      value: formatMAD(
        perms.has('finance:reports')
          ? data.kpis.monthlyRevenueCentimes
          : data.kpis.dailyRevenueCentimes,
        lang
      ),
      sub: `${t.kpi.unpaidInvoices} : ${data.kpis.unpaidInvoicesCount} · ${formatMAD(data.kpis.unpaidInvoicesCentimes, lang)}`,
      onClick: () => onNavigate(perms.has('finance:reports') ? 'reports' : 'invoices'),
    },
  ].filter(Boolean) as Array<{ label: string; value: string; sub: string; onClick: () => void }>;

  return (
    <div className="space-y-6">
      <PageHeader
        title={greeting}
        subtitle={`${formatDateCasablanca(data.today, lang)} · ${user.title || user.roleCode}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {perms.has('patients:write') && (
              <button type="button" onClick={() => onNavigate('patients')} className={btnSecondaryCls}>
                <UserPlus className="w-4 h-4" />
                {t.quickActions.addPatient}
              </button>
            )}
            {perms.has('clinical:write') && (
              <button type="button" onClick={() => onNavigate('consultations')} className={btnPrimaryCls}>
                <Stethoscope className="w-4 h-4" />
                {t.quickActions.startConsultation}
              </button>
            )}
          </div>
        }
      />

      {/* Quick actions strip */}
      <div className="flex flex-wrap gap-2 no-print">
        {perms.has('appointments:manage') && (
          <button type="button" onClick={() => onNavigate('appointments')} className={btnSecondaryCls}>
            <CalendarPlus className="w-3.5 h-3.5" />
            {t.quickActions.newAppointment}
          </button>
        )}
        {perms.has('prescriptions:write') && (
          <button type="button" onClick={() => onNavigate('prescriptions')} className={btnSecondaryCls}>
            <FilePlus2 className="w-3.5 h-3.5" />
            {t.quickActions.createPrescription}
          </button>
        )}
        {perms.has('invoices:manage') && (
          <>
            <button type="button" onClick={() => onNavigate('invoices')} className={btnSecondaryCls}>
              <Receipt className="w-3.5 h-3.5" />
              {t.quickActions.createInvoice}
            </button>
            <button type="button" onClick={() => onNavigate('payments')} className={btnSecondaryCls}>
              <CreditCard className="w-3.5 h-3.5" />
              {t.quickActions.registerPayment}
            </button>
          </>
        )}
      </div>

      {/* KPI Row — Single elevation, tabular figures */}
      {kpiCards.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {kpiCards.map((card) => (
            <button
              key={card.label}
              type="button"
              onClick={card.onClick}
              className="text-start rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-teal-600/40 transition-colors cursor-pointer"
            >
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{card.label}</p>
              <p className="mt-2 text-2xl font-semibold text-slate-900 dark:text-white tabular-nums tracking-tight">
                {card.value}
              </p>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums truncate">
                {card.sub}
              </p>
            </button>
          ))}
        </div>
      )}

      {/* Charts Row */}
      {(perms.has('appointments:manage') || perms.has('finance:reports')) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {perms.has('appointments:manage') && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">
                {lang === 'ar'
                  ? 'المواعيد والاستشارات (7 أيام)'
                  : lang === 'en'
                  ? 'Appointments & Consultations (7 days)'
                  : 'Rendez-vous et consultations (7 jours)'}
              </h2>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.chartDays}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" opacity={0.4} />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#64748b' }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#1e293b',
                        borderRadius: '8px',
                        color: '#f8fafc',
                        fontSize: '12px',
                      }}
                    />
                    <Bar dataKey="appointments" name={t.nav.appointments} fill="#0B2545" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="consultations" name={t.nav.consultations} fill="#0D9488" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
          )}

          {perms.has('finance:reports') && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">
                {lang === 'ar'
                  ? 'المداخيل اليومية (MAD)'
                  : lang === 'en'
                  ? 'Daily Revenue (MAD)'
                  : 'Recettes encaissées (MAD)'}
              </h2>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.chartDays}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" opacity={0.4} />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#1e293b',
                        borderRadius: '8px',
                        color: '#f8fafc',
                        fontSize: '12px',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="revenueMad"
                      name="MAD"
                      stroke="#0D9488"
                      fill="#0D9488"
                      fillOpacity={0.14}
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>
          )}
        </div>
      )}

      {/* Schedule & Waiting Room */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {perms.has('appointments:manage') && (
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t.kpi.todayAppointments}
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('appointments')}
                className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
              >
                {t.nav.appointments}
              </button>
            </div>
            {data.todaySchedule.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 text-center">{t.noData}</div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.todaySchedule.map((appt) => (
                  <button
                    key={appt.id}
                    type="button"
                    onClick={() => onOpenPatient(appt.patient_id)}
                    className="w-full flex items-center justify-between gap-4 px-5 py-3 text-start hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {appt.first_name} {appt.last_name}
                      </p>
                      <p className="text-xs text-slate-500 truncate">
                        {appt.start_time} · {appt.duration_min} min{appt.reason ? ` · ${appt.reason}` : ''}
                      </p>
                    </div>
                    <span className={`text-xs font-medium shrink-0 ${statusTone(appt.status)}`}>
                      {statusLabel(appt.status, lang)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {perms.has('appointments:manage') && (
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t.nav.waitingRoom}
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('waiting-room')}
                className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
              >
                {t.nav.waitingRoom}
              </button>
            </div>
            {data.waitingList.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 text-center">{t.noData}</div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.waitingList.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-4 px-5 py-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {entry.position}. {entry.first_name} {entry.last_name}
                      </p>
                      <p className="text-xs text-slate-500 tabular-nums">
                        {formatTimeCasablanca(entry.arrived_at)}
                        {entry.priority !== 'normal' ? ` · ${statusLabel(entry.priority, lang)}` : ''}
                      </p>
                    </div>
                    <span className={`text-xs font-medium shrink-0 ${statusTone(entry.status)}`}>
                      {statusLabel(entry.status, lang)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      {/* Recent patients & consultations */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {perms.has('patients:read') && (
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {lang === 'ar' ? 'المرضى الأخيرون' : lang === 'en' ? 'Recent Patients' : 'Patients récents'}
              </h2>
            </div>
            {data.recentPatients.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 text-center">{t.noData}</div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.recentPatients.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onOpenPatient(p.id)}
                    className="w-full flex items-center justify-between px-5 py-3 text-start hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                  >
                    <div>
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {p.first_name} {p.last_name}
                      </p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        {p.patient_number}{p.phone ? ` · ${p.phone}` : ''}
                      </p>
                    </div>
                    <span className="text-xs text-slate-400 tabular-nums">
                      {formatDateCasablanca(p.created_at, lang)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {perms.has('clinical:read') && (
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {lang === 'ar' ? 'الاستشارات الأخيرة' : lang === 'en' ? 'Recent Consultations' : 'Consultations récentes'}
              </h2>
            </div>
            {data.recentConsultations.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 text-center">{t.noData}</div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.recentConsultations.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onOpenPatient(c.patient_id)}
                    className="w-full flex items-center justify-between gap-4 px-5 py-3 text-start hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {c.first_name} {c.last_name}
                      </p>
                      <p className="text-xs text-slate-500 truncate">
                        {c.diagnosis || c.reason || formatDateCasablanca(c.consulted_at, lang)}
                      </p>
                    </div>
                    <span className={`text-xs font-medium shrink-0 ${statusTone(c.status)}`}>
                      {statusLabel(c.status, lang)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
