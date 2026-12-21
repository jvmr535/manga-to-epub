import { useI18n, type Locale } from '~/i18n'

const OPTIONS: ReadonlyArray<{ value: Locale; label: string }> = [
  { value: 'en', label: 'EN' },
  { value: 'pt-br', label: 'PT' },
]

/** Compact editorial language switcher (English / Portuguese). */
export function LocaleToggle() {
  const { locale, setLocale, t } = useI18n()

  return (
    <div
      className="inline-flex items-center rounded-md border border-line bg-surface p-0.5 text-[11px] font-medium"
      role="group"
      aria-label={t.locale.label}
    >
      {OPTIONS.map((opt) => {
        const active = locale === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => setLocale(opt.value)}
            aria-pressed={active}
            className={`rounded-[4px] px-1.5 py-0.5 transition-colors ${
              active
                ? 'bg-hanko text-hanko-ink'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
