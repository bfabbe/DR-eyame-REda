import { Eye, EyeOff, Globe, Lock, ShieldCheck } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { BrandLogo } from '../components/BrandLogo';
import { btnPrimaryCls, inputCls, labelCls } from '../components/UiPrimitives';
import { apiRequest, setAuthToken } from '../lib/api';
import { getDir, translations, type Lang } from '../lib/i18n';
import type { UserSession } from '../types';

interface LoginPageProps {
  lang: Lang;
  onChangeLang: (lang: Lang) => void;
  onAuthenticated: (user: UserSession) => void;
}

export function LoginPage({ lang, onChangeLang, onAuthenticated }: LoginPageProps) {
  const t = translations[lang];
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('Dr. Eyame Reda');
  const [username, setUsername] = useState('eyame.reda');
  const [email, setEmail] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [remember, setRemember] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  useEffect(() => {
    apiRequest<{ needsSetup: boolean }>('/api/auth/setup-status')
      .then((res) => setNeedsSetup(res.needsSetup))
      .catch(() => setNeedsSetup(false));
  }, []);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setInfoMsg('');
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string; user: UserSession }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password, remember }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur de connexion');
    } finally {
      setLoading(false);
    }
  };

  const handleSetup = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (password.length < 8) {
      setError(lang === 'ar' ? 'كلمة المرور يجب أن تحتوي على 8 أحرف على الأقل.' : lang === 'en' ? 'Password must be at least 8 characters.' : 'Le mot de passe doit contenir au moins 8 caractères.');
      return;
    }
    if (password !== confirmPassword) {
      setError(lang === 'ar' ? 'كلمتا المرور غير متطابقتين.' : lang === 'en' ? 'Passwords do not match.' : 'Les mots de passe ne correspondent pas.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string; user: UserSession }>('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({ fullName, username, email, password, language: lang }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur de configuration');
    } finally {
      setLoading(false);
    }
  };

  const handleForgot = async () => {
    setError('');
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', { method: 'POST' });
      setInfoMsg(res.message);
    } catch {
      setInfoMsg('Contactez le médecin titulaire ou l’administrateur système.');
    }
  };

  return (
    <div dir={getDir(lang)} className="min-h-screen grid lg:grid-cols-2 bg-slate-50 dark:bg-slate-950">
      {/* Left architectural panel */}
      <div className="hidden lg:flex relative overflow-hidden bg-[#0B2545] flex-col justify-between p-12">
        <img
          src="/src/assets/images/dr_eyame_reda_login_art_1797717535301.jpg"
          alt="Cabinet médical Dr. Eyame Reda"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#061529]/95 via-[#0B2545]/60 to-[#0B2545]/40" />

        <div className="relative z-10">
          <BrandLogo inverted />
        </div>

        <div className="relative z-10 max-w-md space-y-4">
          <p className="text-xs font-medium tracking-wide text-teal-300">
            {t.doctorTitle} · {t.country}
          </p>
          <h2 className="text-3xl font-semibold text-white leading-tight text-balance">
            {lang === 'ar'
              ? 'إدارة طبية دقيقة وآمنة لعيادة د. أيام رضا.'
              : lang === 'en'
              ? 'Structured, confidential clinical management for Dr. Eyame Reda.'
              : 'Gestion clinique structurée et confidentielle pour le cabinet du Dr. Eyame Reda.'}
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            {lang === 'ar'
              ? 'ملفات المرضى، المواعيد، الاستشارات، الوصفات الطبية، الفوترة بالدرهم المغربي والعمل دون اتصال.'
              : lang === 'en'
              ? 'Patient records, scheduling, consultations, signed prescriptions, MAD billing, and offline-first drafts.'
              : 'Dossiers patients, rendez-vous, salle d’attente, consultations immuables, ordonnances signées, facturation en MAD et continuité hors ligne.'}
          </p>
        </div>

        <div className="relative z-10 flex items-center gap-2 text-xs text-slate-300/90">
          <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
          <span>
            {lang === 'ar'
              ? 'حماية المعطيات الطبية وفق متطلبات الخصوصية بالمغرب'
              : lang === 'en'
              ? 'Role-based access, audit trails, and Moroccan privacy readiness'
              : 'Contrôle d’accès par rôle, journalisation d’audit et chiffrement des sessions'}
          </span>
        </div>
      </div>

      {/* Right form panel */}
      <div className="flex flex-col justify-between p-6 sm:p-10 lg:p-14 bg-white dark:bg-slate-900">
        <div className="flex items-center justify-between gap-4">
          <div className="lg:hidden">
            <BrandLogo />
          </div>
          <div className="ms-auto flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
            <Globe className="w-3.5 h-3.5 text-slate-500 mx-1.5" aria-hidden="true" />
            {(['fr', 'ar', 'en'] as Lang[]).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => onChangeLang(code)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  lang === code
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {code.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <div className="w-full max-w-sm mx-auto my-10">
          {needsSetup === null ? (
            <div className="py-12 text-center text-sm text-slate-500">{t.loading}</div>
          ) : needsSetup ? (
            <form onSubmit={handleSetup} className="space-y-4">
              <div className="mb-6">
                <h1 className="text-2xl font-semibold text-slate-900 dark:text-white">{t.setupTitle}</h1>
                <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">{t.setupSubtitle}</p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                  {error}
                </div>
              )}

              <div>
                <label className={labelCls}>{t.fullName}</label>
                <input className={inputCls} value={fullName} onChange={(e) => setFullName(e.target.value)} required />
              </div>
              <div>
                <label className={labelCls}>{t.username}</label>
                <input className={inputCls} value={username} onChange={(e) => setUsername(e.target.value)} required pattern="[a-zA-Z0-9._-]+" />
              </div>
              <div>
                <label className={labelCls}>{t.email}</label>
                <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="dr@cabinet.ma" required />
              </div>
              <div>
                <label className={labelCls}>{t.password}</label>
                <div className="relative">
                  <input
                    className={inputCls}
                    type={showPwd ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    minLength={8}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPwd((v) => !v)}
                    className="absolute inset-y-0 end-2.5 flex items-center text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div>
                <label className={labelCls}>{t.confirmPassword}</label>
                <input
                  className={inputCls}
                  type={showPwd ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  minLength={8}
                  required
                />
              </div>

              <button type="submit" disabled={loading} className={`${btnPrimaryCls} w-full py-2.5 mt-2`}>
                <Lock className="w-4 h-4" />
                {loading ? t.loading : t.createAccount}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-4">
              <div className="mb-6">
                <h1 className="text-2xl font-semibold text-slate-900 dark:text-white">{t.loginTitle}</h1>
                <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">{t.loginSubtitle}</p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                  {error}
                </div>
              )}
              {infoMsg && (
                <div className="p-3 rounded-lg bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 text-xs text-teal-800 dark:text-teal-200 leading-relaxed">
                  {infoMsg}
                </div>
              )}

              <div>
                <label className={labelCls}>{t.usernameOrEmail}</label>
                <input
                  className={inputCls}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  autoComplete="username"
                  required
                />
              </div>
              <div>
                <label className={labelCls}>{t.password}</label>
                <div className="relative">
                  <input
                    className={inputCls}
                    type={showPwd ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPwd((v) => !v)}
                    aria-label="Toggle password visibility"
                    className="absolute inset-y-0 end-2.5 flex items-center text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-xs">
                <label className="flex items-center gap-2 text-slate-600 dark:text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                    className="rounded border-slate-300 text-teal-600"
                  />
                  <span>{t.rememberSession}</span>
                </label>
                <button
                  type="button"
                  onClick={handleForgot}
                  className="text-teal-700 dark:text-teal-400 hover:underline whitespace-nowrap cursor-pointer"
                >
                  {t.forgotPassword}
                </button>
              </div>

              <button type="submit" disabled={loading} className={`${btnPrimaryCls} w-full py-2.5 mt-2`}>
                <Lock className="w-4 h-4" />
                {loading ? t.loading : t.signIn}
              </button>
            </form>
          )}
        </div>

        <p className="text-xs text-slate-400 text-center">
          © {new Date().getFullYear()} Dr Eyame Reda · {t.doctorTitle} · {t.country}
        </p>
      </div>
    </div>
  );
}
