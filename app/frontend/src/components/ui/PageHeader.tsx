import { Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import { useI18n } from '~/i18n'

export interface PageHeaderProps {
  /** Short editorial eyebrow above the title (e.g. "03 · Library"). */
  eyebrow?: string
  title: string
  subtitle?: string
  /** Primary action rendered on the right (e.g. Sync button). */
  action?: ReactNode
  /** Displays a back navigation link when provided. */
  backTo?: '/' | '/pasta' | '/downloads' | '/montagens'
  backLabel?: string
}

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  action,
  backTo,
  backLabel,
}: PageHeaderProps) {
  const { t } = useI18n()

  return (
    <div className="space-y-4 border-b border-line pb-5">
      {backTo && (
        <Link
          to={backTo}
          className="inline-flex w-fit items-center gap-1.5 text-xs font-medium text-ink-muted transition-colors hover:text-ink"
        >
          <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" />
          {backLabel ?? t.nav.back}
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          {eyebrow && (
            <p className="mb-1 text-[11px] font-medium tracking-[0.2em] text-hanko uppercase">
              {eyebrow}
            </p>
          )}
          <h1 className="font-serif text-3xl font-semibold tracking-tight text-ink">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-1 text-sm text-ink-secondary">{subtitle}</p>
          )}
        </div>
        {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
      </div>
    </div>
  )
}
