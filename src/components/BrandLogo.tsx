interface BrandLogoProps {
  compact?: boolean;
  inverted?: boolean;
}

export function BrandLogo({ compact = false, inverted = false }: BrandLogoProps) {
  return (
    <div className="flex items-center gap-3 select-none min-w-0">
      <svg
        width={compact ? 32 : 36}
        height={compact ? 32 : 36}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="shrink-0"
        aria-hidden="true"
      >
        <rect width="64" height="64" rx="14" fill={inverted ? '#133B63' : '#0B2545'} />
        <rect x="4" y="4" width="56" height="56" rx="10" stroke="#14B8A6" strokeWidth="1.5" strokeOpacity="0.35" />
        <path d="M32 16V48M16 32H48" stroke="#14B8A6" strokeWidth="6.5" strokeLinecap="round" />
        <circle cx="32" cy="32" r="4.5" fill={inverted ? '#133B63' : '#0B2545'} />
        <circle cx="32" cy="32" r="2.3" fill="#C6A13B" />
      </svg>
      {!compact && (
        <span
          className={`text-base font-bold tracking-tight whitespace-nowrap truncate ${
            inverted ? 'text-white' : 'text-slate-900 dark:text-slate-100'
          }`}
          style={{ fontFamily: 'var(--font-display)' }}
        >
          Dr Eyame Reda
        </span>
      )}
    </div>
  );
}
