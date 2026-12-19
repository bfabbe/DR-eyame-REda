// Helper to safely resolve private file paths inside a base directory
import path from 'path';

export function resolveSafeStoragePath(baseDir: string, storageKey: string): string | null {
  if (!storageKey || storageKey.includes('..') || storageKey.includes('\0')) {
    return null;
  }
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, storageKey);
  if (!resolved.startsWith(normalizedBase + path.sep)) {
    return null;
  }
  return resolved;
}

// Precise integer centimes helper for Moroccan Dirham (MAD)
export function toCentimes(madAmount: number | string): number {
  const numeric = typeof madAmount === 'string' ? Number(madAmount.replace(',', '.').trim()) : madAmount;
  if (!Number.isFinite(numeric) || numeric < 0) return 0;
  return Math.round(numeric * 100);
}

export function isValidUuidLike(id: string): boolean {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{6,80}$/.test(id);
}

export function sanitizeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const trimmed = str.replace(/\r?\n/g, ' ');
  const neutralized = /^[=+\-@\t\r]/.test(trimmed) ? `'${trimmed}` : trimmed;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export function getCasablancaToday(): string {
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

export function getCasablancaMonthPrefix(): string {
  return getCasablancaToday().slice(0, 7);
}
