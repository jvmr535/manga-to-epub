import { useI18n } from '~/i18n'

export interface BrandMarkProps {
  size?: 'sm' | 'md'
  showSubtitle?: boolean
}

/** Vermilion hanko seal + editorial wordmark for Hanko Press. */
export function BrandMark({ size = 'md', showSubtitle = false }: BrandMarkProps) {
  const { t } = useI18n()
  const stampSize = size === 'sm' ? 'h-8 w-8 text-xs' : 'h-9 w-9 text-sm'
  const titleSize = size === 'sm' ? 'text-base' : 'text-[17px]'

  return (
    <span className="inline-flex items-center gap-2.5 text-ink">
      <span
        className={`flex shrink-0 items-center justify-center rounded-[3px] border border-hanko bg-hanko font-serif font-semibold text-hanko-ink ${stampSize}`}
        aria-hidden="true"
      >
        印
      </span>
      <span className="flex flex-col leading-none">
        <span className={`font-serif font-semibold tracking-tight ${titleSize}`}>
          {t.brand.name}
        </span>
        {showSubtitle && (
          <span className="mt-1 text-[10px] font-medium tracking-[0.18em] text-ink-muted uppercase">
            {t.brand.subtitle}
          </span>
        )}
      </span>
    </span>
  )
}
