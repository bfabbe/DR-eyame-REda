import {
  Activity,
  Archive,
  BarChart3,
  Bell,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  FileText,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  Pill,
  Receipt,
  RefreshCw,
  ScanLine,
  Search,
  Settings,
  ShieldCheck,
  Stethoscope,
  Sun,
  UserCog,
  Users,
  Wallet,
  X,
  ClipboardList,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ComponentType } from 'react';
import { BrandLogo } from './components/BrandLogo';
import { PWAInstallButton } from './components/PWAInstallButton';
import { useOnlineStatus } from './hooks/usePWAInstall';
import { apiRequest, setAuthToken } from './lib/api';
import { getDir, translations, type Lang } from './lib/i18n';
import {
  clearOfflineStoreOnLogout,
  getPendingOfflineActions,
  updateOfflineActionStatus,
} from './lib/offlineDb';
import {
  BackupPage,
  InventoryPage,
  NotificationsPage,
  SecurityAuditPage,
  SettingsPage,
  StaffPage,
} from './pages/AdminPages';
import { AppointmentsPage } from './pages/AppointmentsPage';
import { ConsultationsPage } from './pages/ConsultationsPage';
import { DashboardPage } from './pages/DashboardPage';
import { DocumentsPage } from './pages/DocumentsPage';
import { ExaminationsPage } from './pages/ExaminationsPage';
import {
  ExpensesPage,
  FinancialReportsPage,
  InvoicesPage,
  PaymentsPage,
} from './pages/FinancePages';
import { LoginPage } from './pages/LoginPage';
import { MedicationsPage } from './pages/MedicationsPage';
import { PatientProfilePage } from './pages/PatientProfilePage';
import { PatientsPage } from './pages/PatientsPage';
import { PrescriptionsPage } from './pages/PrescriptionsPage';
import { WaitingRoomPage } from './pages/WaitingRoomPage';
import type { ClinicSettings, RouteId, UserSession } from './types';

interface NavItem {
  id: RouteId;
  labelKey: keyof typeof translations.fr.nav;
  icon: ComponentType<{ className?: string }>;
  permission?: string;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', labelKey: 'dashboard', icon: LayoutDashboard },
  { id: 'patients', labelKey: 'patients', icon: Users, permission: 'patients:read' },
  { id: 'appointments', labelKey: 'appointments', icon: Calendar, permission: 'appointments:manage' },
  { id: 'waiting-room', labelKey: 'waitingRoom', icon: Clock, permission: 'appointments:manage' },
  { id: 'consultations', labelKey: 'consultations', icon: Stethoscope, permission: 'clinical:read' },
  { id: 'prescriptions', labelKey: 'prescriptions', icon: ClipboardList, permission: 'prescriptions:read' },
  { id: 'medications', labelKey: 'medications', icon: Pill },
  { id: 'laboratory', labelKey: 'laboratory', icon: FlaskConical, permission: 'exams:read' },
  { id: 'radiology', labelKey: 'radiology', icon: ScanLine, permission: 'exams:read' },
  { id: 'documents', labelKey: 'documents', icon: FileText, permission: 'documents:manage' },
  { id: 'invoices', labelKey: 'invoices', icon: Receipt, permission: 'invoices:manage' },
  { id: 'payments', labelKey: 'payments', icon: CreditCard, permission: 'invoices:manage' },
  { id: 'expenses', labelKey: 'expenses', icon: Wallet, permission: 'finance:reports' },
  { id: 'reports', labelKey: 'reports', icon: BarChart3, permission: 'finance:reports' },
  { id: 'staff', labelKey: 'staff', icon: UserCog, permission: 'staff:manage' },
  { id: 'inventory', labelKey: 'inventory', icon: Package, permission: 'inventory:manage' },
  { id: 'notifications', labelKey: 'notifications', icon: Bell },
  { id: 'backup', labelKey: 'backup', icon: Archive, permission: 'backup:manage' },
  { id: 'security', labelKey: 'security', icon: ShieldCheck, permission: 'audit:read' },
  { id: 'settings', labelKey: 'settings', icon: Settings, permission: 'settings:manage' },
];

export default function App() {
  const [user, setUser] = useState<UserSession | null>(null);
  const [clinic, setClinic] = useState<ClinicSettings | null>(null);
  const [lang, setLang] = useState<Lang>('fr');
  const [dark, setDark] = useState(false);
  const [route, setRoute] = useState<RouteId>('dashboard');
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle');
  const [pendingCount, setPendingCount] = useState(0);

  const isOnline = useOnlineStatus();
  const t = translations[lang];

  // Apply RTL direction and theme class to <html>
  useEffect(() => {
    document.documentElement.dir = getDir(lang);
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  const loadClinic = useCallback(async () => {
    try {
      const res = await apiRequest<{ clinic: ClinicSettings }>('/api/settings');
      setClinic(res.clinic);
    } catch {
      // ignore
    }
  }, []);

  const runSync = useCallback(async () => {
    if (!user || !navigator.onLine) return;
    const pending = await getPendingOfflineActions();
    setPendingCount(pending.length);
    if (pending.length === 0) {
      setSyncState('synced');
      return;
    }
    setSyncState('syncing');
    try {
      const res = await apiRequest<{ results: Array<{ idempotencyKey: string; status: string }> }>(
        '/api/sync/push',
        {
          method: 'POST',
          body: JSON.stringify({ deviceId: 'web-pwa', events: pending }),
        }
      );
      for (const r of res.results) {
        await updateOfflineActionStatus(
          r.idempotencyKey,
          r.status === 'applied' ? 'synced' : r.status === 'conflict' ? 'conflict' : 'error'
        );
      }
      const left = await getPendingOfflineActions();
      setPendingCount(left.length);
      setSyncState('synced');
    } catch {
      setSyncState('error');
    }
  }, [user]);

  useEffect(() => {
    if (user && isOnline) {
      loadClinic();
      runSync();
    }
  }, [user, isOnline, loadClinic, runSync]);

  const handleAuthenticated = (u: UserSession) => {
    setUser(u);
    setLang(u.language || 'fr');
    setDark(u.theme === 'dark');
    setRoute('dashboard');
  };

  const handleChangeLang = (next: Lang) => {
    setLang(next);
    if (user) {
      apiRequest('/api/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ language: next }),
      }).catch(() => {});
    }
  };

  const handleToggleTheme = () => {
    const next = !dark;
    setDark(next);
    if (user) {
      apiRequest('/api/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ theme: next ? 'dark' : 'light' }),
      }).catch(() => {});
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore network error during sign out
    }
    await clearOfflineStoreOnLogout();
    setAuthToken('');
    setUser(null);
    setClinic(null);
    setSelectedPatientId(null);
  };

  const openPatient = (id: string) => {
    setSelectedPatientId(id);
    setRoute('patient-profile');
    setMobileMenuOpen(false);
  };

  if (!user) {
    return (
      <LoginPage
        lang={lang}
        onChangeLang={handleChangeLang}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const perms = new Set(user.permissions);
  const visibleNav = NAV_ITEMS.filter((item) => !item.permission || perms.has(item.permission));

  const renderContent = () => {
    switch (route) {
      case 'dashboard':
        return <DashboardPage user={user} lang={lang} onNavigate={setRoute} onOpenPatient={openPatient} />;
      case 'patients':
        return <PatientsPage user={user} lang={lang} onOpenPatient={openPatient} />;
      case 'patient-profile':
        return selectedPatientId ? (
          <PatientProfilePage
            patientId={selectedPatientId}
            user={user}
            lang={lang}
            onBack={() => setRoute('patients')}
            onNavigate={setRoute}
          />
        ) : (
          <PatientsPage user={user} lang={lang} onOpenPatient={openPatient} />
        );
      case 'appointments':
        return <AppointmentsPage lang={lang} />;
      case 'waiting-room':
        return <WaitingRoomPage lang={lang} />;
      case 'consultations':
        return <ConsultationsPage user={user} clinic={clinic} lang={lang} />;
      case 'prescriptions':
        return <PrescriptionsPage user={user} clinic={clinic} lang={lang} />;
      case 'medications':
        return <MedicationsPage user={user} lang={lang} />;
      case 'laboratory':
        return <ExaminationsPage type="laboratory" user={user} lang={lang} />;
      case 'radiology':
        return <ExaminationsPage type="radiology" user={user} lang={lang} />;
      case 'documents':
        return <DocumentsPage clinic={clinic} lang={lang} />;
      case 'invoices':
        return <InvoicesPage user={user} clinic={clinic} lang={lang} />;
      case 'payments':
        return <PaymentsPage user={user} lang={lang} />;
      case 'expenses':
        return <ExpensesPage user={user} lang={lang} />;
      case 'reports':
        return <FinancialReportsPage user={user} lang={lang} />;
      case 'staff':
        return <StaffPage user={user} lang={lang} />;
      case 'inventory':
        return <InventoryPage user={user} lang={lang} />;
      case 'notifications':
        return <NotificationsPage lang={lang} />;
      case 'backup':
        return <BackupPage user={user} lang={lang} />;
      case 'security':
        return <SecurityAuditPage user={user} lang={lang} />;
      case 'settings':
        return <SettingsPage user={user} clinic={clinic} lang={lang} onUpdated={setClinic} />;
      default:
        return <DashboardPage user={user} lang={lang} onNavigate={setRoute} onOpenPatient={openPatient} />;
    }
  };

  const handleGlobalSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (globalSearch.trim()) {
      setRoute('patients');
    }
  };

  return (
    <div dir={getDir(lang)} className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden lg:flex flex-col shrink-0 border-e border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 transition-all duration-200 no-print ${
          sidebarCollapsed ? 'w-[72px]' : 'w-64'
        }`}
      >
        <div className="h-16 flex items-center justify-between px-4 border-b border-slate-200 dark:border-slate-800">
          <BrandLogo compact={sidebarCollapsed} />
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label="Toggle sidebar"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            {sidebarCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = route === item.id || (item.id === 'patients' && route === 'patient-profile');
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setRoute(item.id)}
                title={sidebarCollapsed ? t.nav[item.labelKey] : undefined}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#0B2545] text-white dark:bg-teal-600'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {!sidebarCollapsed && <span className="truncate whitespace-nowrap">{t.nav[item.labelKey]}</span>}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {!sidebarCollapsed && <span>{t.logout}</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print">
          <div className="fixed inset-0 bg-slate-950/50" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative z-10 w-72 max-w-[85vw] bg-white dark:bg-slate-900 flex flex-col h-full border-e border-slate-200 dark:border-slate-800">
            <div className="h-16 flex items-center justify-between px-4 border-b border-slate-200 dark:border-slate-800">
              <BrandLogo />
              <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-2 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
              {visibleNav.map((item) => {
                const Icon = item.icon;
                const active = route === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setRoute(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium cursor-pointer ${
                      active ? 'bg-[#0B2545] text-white dark:bg-teal-600' : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{t.nav[item.labelKey]}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-rose-600"
              >
                <LogOut className="w-4 h-4" />
                {t.logout}
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 h-16 px-4 lg:px-6 flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur no-print">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            <form onSubmit={handleGlobalSearchSubmit} className="hidden sm:flex relative w-full max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
              <input
                type="search"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder={t.searchGlobal}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 ps-9 pe-3 py-1.5 text-sm focus:border-teal-600 focus:outline-none"
              />
            </form>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Sync / Connectivity indicator */}
            <button
              type="button"
              onClick={runSync}
              className={`hidden md:inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                !isOnline
                  ? 'border-amber-300 text-amber-700 dark:text-amber-300'
                  : syncState === 'error'
                  ? 'border-rose-300 text-rose-700 dark:text-rose-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {syncState === 'syncing' ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Activity className="w-3.5 h-3.5" />
              )}
              <span>
                {!isOnline
                  ? t.offline
                  : syncState === 'syncing'
                  ? t.syncing
                  : syncState === 'error'
                  ? t.syncError
                  : pendingCount > 0
                  ? `${pendingCount} · ${t.syncNow}`
                  : t.online}
              </span>
            </button>

            <PWAInstallButton lang={lang} />

            {/* Language Selector */}
            <select
              aria-label="Language"
              value={lang}
              onChange={(e) => handleChangeLang(e.target.value as Lang)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs font-medium cursor-pointer"
            >
              <option value="fr">FR</option>
              <option value="ar">AR</option>
              <option value="en">EN</option>
            </select>

            {/* Theme Toggle */}
            <button
              type="button"
              onClick={handleToggleTheme}
              aria-label="Toggle theme"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {/* User Profile */}
            <div className="flex items-center gap-2.5 ps-2 border-s border-slate-200 dark:border-slate-800">
              {user.roleCode === 'DOCTOR' ? (
                <img
                  src="/src/assets/images/dr_eyame_reda_portrait_1797717533831.jpg"
                  alt={user.fullName}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-[#0B2545] text-white text-xs font-semibold flex items-center justify-center shrink-0">
                  {user.fullName.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="hidden xl:block leading-tight">
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  {user.fullName}
                </p>
                <p className="text-[11px] text-slate-500 whitespace-nowrap">{user.roleCode}</p>
              </div>
            </div>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 pb-24 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {!isOnline && (
            <div className="mb-4 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 no-print">
              Mode hors ligne actif — les brouillons créés sont conservés localement et seront synchronisés automatiquement dès le retour de la connexion.
            </div>
          )}
          {renderContent()}
        </main>

        {/* Mobile Bottom Navigation */}
        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 no-print">
          {[
            { id: 'dashboard' as RouteId, icon: LayoutDashboard, label: 'Accueil' },
            { id: 'patients' as RouteId, icon: Users, label: 'Patients' },
            { id: 'appointments' as RouteId, icon: Calendar, label: 'RDV' },
            { id: 'waiting-room' as RouteId, icon: Clock, label: 'Attente' },
          ].map((nav) => {
            const Icon = nav.icon;
            const active = route === nav.id;
            return (
              <button
                key={nav.id}
                type="button"
                onClick={() => setRoute(nav.id)}
                className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium cursor-pointer ${
                  active ? 'text-teal-700 dark:text-teal-400' : 'text-slate-500'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{nav.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium text-slate-500 cursor-pointer"
          >
            <Menu className="w-4 h-4" />
            <span>Menu</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
