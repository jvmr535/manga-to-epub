import type { ExportFormat } from '~/api/client'

const OPTIONS: { value: ExportFormat; label: string; title: string }[] = [
  { value: 'epub', label: 'EPUB', title: 'Exportar apenas como EPUB 3 (Kindle)' },
  { value: 'pdf', label: 'PDF', title: 'Exportar apenas como PDF' },
  { value: 'both', label: 'Ambos', title: 'Exportar como EPUB 3 e PDF' },
]

export function ExportFormatSelector({
  value,
  onChange,
  compact = false,
  className = '',
}: {
  value: ExportFormat
  onChange: (next: ExportFormat) => void
  compact?: boolean
  className?: string
}) {
  return (
    <div
      className={`inline-flex items-center overflow-hidden rounded-lg border border-white/15 bg-neutral-900/90 ${className}`}
      role="group"
      aria-label="Formato de exportação"
    >
      {!compact && (
        <span className="border-r border-white/10 px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
          Formato
        </span>
      )}
      {OPTIONS.map((opt) => {
        const active = value === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            aria-pressed={active}
            title={opt.title}
            className={`px-2.5 font-mono font-bold transition-colors ${
              compact ? 'py-1 text-[11px]' : 'py-1.5 text-xs'
            } ${
              active
                ? 'bg-[#e0483e] text-[#fff9f0]'
                : 'text-neutral-400 hover:bg-white/[0.06] hover:text-neutral-100'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

/** Selos compactos para sinalizar quais formatos (EPUB / PDF) existem no disco. */
export function FormatBadges({
  formats,
  size = 'sm',
}: {
  formats?: string[]
  size?: 'xs' | 'sm'
}) {
  const list = formats ?? []
  if (list.length === 0) return null
  const cls =
    size === 'xs'
      ? 'px-1.5 py-0.5 text-[9px] tracking-wider'
      : 'px-1.5 py-0.5 text-[10px] tracking-wider'
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {list.includes('epub') && (
        <span
          className={`rounded border border-amber-500/40 bg-amber-950/50 font-mono font-bold uppercase text-amber-200 ${cls}`}
        >
          EPUB
        </span>
      )}
      {list.includes('pdf') && (
        <span
          className={`rounded border border-sky-500/40 bg-sky-950/50 font-mono font-bold uppercase text-sky-200 ${cls}`}
        >
          PDF
        </span>
      )}
    </span>
  )
}
