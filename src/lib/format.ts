import type { Lang } from './i18n';

export function formatMAD(centimes: number | undefined | null, lang: Lang = 'fr'): string {
  const value = (Number(centimes || 0) / 100);
  const locale = lang === 'ar' ? 'ar-MA' : lang === 'en' ? 'en-US' : 'fr-MA';
  try {
    return `${new Intl.NumberFormat(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value)} MAD`;
  } catch {
    return `${value.toFixed(2)} MAD`;
  }
}

export function formatDateCasablanca(iso: string | undefined | null, lang: Lang = 'fr'): string {
  if (!iso) return '—';
  const locale = lang === 'ar' ? 'ar-MA' : lang === 'en' ? 'en-GB' : 'fr-FR';
  try {
    const d = iso.length === 10 ? new Date(`${iso}T12:00:00Z`) : new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat(locale, {
      timeZone: 'Africa/Casablanca',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
    }).format(d);
  } catch {
    return iso.slice(0, 10);
  }
}

export function formatTimeCasablanca(iso: string | undefined | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Africa/Casablanca',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return iso.slice(11, 16);
  }
}

export function formatDateTimeCasablanca(iso: string | undefined | null, lang: Lang = 'fr'): string {
  if (!iso) return '—';
  return `${formatDateCasablanca(iso, lang)} · ${formatTimeCasablanca(iso)}`;
}

export function calcAge(dob: string | undefined | null): string {
  if (!dob) return '—';
  const birth = new Date(`${dob}T00:00:00Z`);
  if (Number.isNaN(birth.getTime())) return '—';
  const now = new Date();
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const m = now.getUTCMonth() - birth.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < birth.getUTCDate())) age -= 1;
  return `${Math.max(0, age)}`;
}

export function todayIsoDate(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Casablanca',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function parseMadToCentimes(input: string): number {
  const clean = input.replace(/\s/g, '').replace(',', '.');
  const n = Number(clean);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
}

export function statusLabel(status: string, lang: Lang = 'fr'): string {
  const map: Record<string, { fr: string; ar: string; en: string }> = {
    scheduled: { fr: 'Planifié', ar: 'مجدول', en: 'Scheduled' },
    confirmed: { fr: 'Confirmé', ar: 'مؤكد', en: 'Confirmed' },
    arrived: { fr: 'Arrivé', ar: 'وصل', en: 'Arrived' },
    waiting: { fr: 'En attente', ar: 'في الانتظار', en: 'Waiting' },
    in_consultation: { fr: 'En consultation', ar: 'في الاستشارة', en: 'In consultation' },
    completed: { fr: 'Terminé', ar: 'مكتمل', en: 'Completed' },
    cancelled: { fr: 'Annulé', ar: 'ملغى', en: 'Cancelled' },
    no_show: { fr: 'Absent', ar: 'غائب', en: 'No-show' },
    draft: { fr: 'Brouillon', ar: 'مسودة', en: 'Draft' },
    finalized: { fr: 'Finalisé', ar: 'نهائي', en: 'Finalized' },
    approved: { fr: 'Approuvée', ar: 'معتمدة', en: 'Approved' },
    signed: { fr: 'Signée', ar: 'موقعة', en: 'Signed' },
    unpaid: { fr: 'Impayée', ar: 'غير مدفوعة', en: 'Unpaid' },
    partial: { fr: 'Partielle', ar: 'مدفوعة جزئياً', en: 'Partial' },
    paid: { fr: 'Payée', ar: 'مدفوعة', en: 'Paid' },
    requested: { fr: 'Demandé', ar: 'مطلوب', en: 'Requested' },
    results_received: { fr: 'Résultats reçus', ar: 'تم استلام النتائج', en: 'Results received' },
    reviewed: { fr: 'Validé', ar: 'تمت المراجعة', en: 'Reviewed' },
    active: { fr: 'Actif', ar: 'نشط', en: 'Active' },
    inactive: { fr: 'Inactif', ar: 'غير نشط', en: 'Inactive' },
    normal: { fr: 'Normal', ar: 'عادي', en: 'Normal' },
    urgent: { fr: 'Urgent', ar: 'مستعجل', en: 'Urgent' },
    senior: { fr: 'Prioritaire', ar: 'أولوية', en: 'Priority' },
    followup: { fr: 'Suivi', ar: 'متابعة', en: 'Follow-up' },
    cash: { fr: 'Espèces', ar: 'نقداً', en: 'Cash' },
    card: { fr: 'Carte', ar: 'بطاقة', en: 'Card' },
    transfer: { fr: 'Virement', ar: 'تحويل بنكي', en: 'Bank transfer' },
    check: { fr: 'Chèque', ar: 'شيك', en: 'Check' },
    other: { fr: 'Autre', ar: 'أخرى', en: 'Other' },
    submitted: { fr: 'Soumis', ar: 'تم التقديم', en: 'Submitted' },
    reimbursed: { fr: 'Remboursé', ar: 'تم التعويض', en: 'Reimbursed' },
    rejected: { fr: 'Rejeté', ar: 'مرفوض', en: 'Rejected' },
  };
  return map[status]?.[lang] || status;
}

export function statusTone(status: string): string {
  switch (status) {
    case 'paid':
    case 'completed':
    case 'finalized':
    case 'signed':
    case 'approved':
    case 'reviewed':
    case 'active':
    case 'reimbursed':
      return 'text-teal-700 dark:text-teal-400';
    case 'waiting':
    case 'arrived':
    case 'partial':
    case 'results_received':
    case 'followup':
    case 'submitted':
      return 'text-amber-700 dark:text-amber-400';
    case 'urgent':
    case 'unpaid':
    case 'cancelled':
    case 'no_show':
    case 'rejected':
    case 'inactive':
      return 'text-rose-700 dark:text-rose-400';
    default:
      return 'text-slate-600 dark:text-slate-400';
  }
}
