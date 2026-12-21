import { createFileRoute, Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Layers,
  Trash2,
} from 'lucide-react'
import {
  api,
  type MangaTree,
  type MountSummary,
} from '~/api/client'
import { ConfirmDialog } from '~/components/ConfirmDialog'
import { Button, PageHeader } from '~/components/ui'
import { useAsync } from '~/hooks/useAsync'
import { useI18n } from '~/i18n'
import { thumbSrc } from '~/utils/img'

/** Primeira capa real no disco da coleção (1ª página do 1º capítulo disponível),
 *  para o card exibir a capa baixada em vez da miniatura online. */
function firstDiskCover(tree: MangaTree | null, jobId: string): string | null {
  if (!tree || !jobId) return null
  for (const vol of tree.volumes) {
    const chap = vol.chapters.find((c) => c.firstPage)
    if (chap)
      return api.mangaPageUrl(jobId, vol.folder, chap.folder, chap.firstPage)
  }
  return null
}

export const Route = createFileRoute('/montagens')({
  component: MontagensPage,
})

/** Formata um ISO-8601 para data/hora curta em pt-BR. */
function formatDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function MontagensPage() {
  const { t, fmt } = useI18n()
  const [tick, setTick] = useState(0)
  const { data, error } = useAsync(() => api.listMounts(), [tick])
  // Downloads existentes: usados para achar a capa real no disco de cada mangá.
  const { data: jobs } = useAsync(() => api.listJobs(), [tick])
  const [confirmState, setConfirmState] = useState<{
    title: string
    message: React.ReactNode
    confirmLabel: string
    onConfirm: () => void
  } | null>(null)

  const list = data ?? []

  // source::slug → jobId de um download que já baixou capítulos. É dele que sai
  // a capa real no disco de cada montagem.
  const jobByManga = useMemo(() => {
    const m = new Map<string, string>()
    for (const j of jobs ?? []) {
      if (j.completedChapters <= 0) continue
      const key = `${j.source}::${j.slug || j.title}`
      if (!m.has(key)) m.set(key, j.jobId)
    }
    return m
  }, [jobs])

  function remove(m: MountSummary) {
    setConfirmState({
      title: t.mounts.removeTitle,
      message: (
        <>
          {t.mounts.removeMessagePrefix}{' '}
          <span className="font-semibold text-ink">{m.title}</span>.{' '}
          {t.mounts.removeMessageSuffix}
        </>
      ),
      confirmLabel: t.mounts.remove,
      onConfirm: async () => {
        setConfirmState(null)
        try {
          await api.removeMount(m.source, m.slug)
        } catch {
          // list is refreshed below regardless
        }
        setTick((t) => t + 1)
      },
    })
  }

  function clearAll() {
    setConfirmState({
      title: t.mounts.clearAllTitle,
      message: <>{t.mounts.clearAllMessage}</>,
      confirmLabel: t.mounts.clearAll,
      onConfirm: async () => {
        setConfirmState(null)
        try {
          await api.clearMounts()
        } catch {
          // list is refreshed below regardless
        }
        setTick((t) => t + 1)
      },
    })
  }

  return (
    <div className="space-y-6">
      <PageHeader
        backTo="/"
        eyebrow={t.mounts.eyebrow}
        title={t.mounts.title}
        subtitle={fmt(
          list.length === 1
            ? t.mounts.subtitleSingular
            : t.mounts.subtitlePlural,
          { count: list.length },
        )}
        action={
          list.length > 0 ? (
            <Button variant="danger" size="sm" onClick={clearAll}>
              <Trash2 size={13} strokeWidth={1.6} aria-hidden="true" />
              {t.mounts.clearAll}
            </Button>
          ) : undefined
        }
      />

      {error && (
        <div className="rounded-md border border-hanko/30 bg-hanko-soft px-4 py-3 text-sm text-hanko">
          {error}
        </div>
      )}

      {/* List */}
      {list.length === 0 && !error ? (
        <div className="rounded-lg border border-dashed border-line-strong bg-surface/60 py-16 text-center">
          <Layers
            size={26}
            strokeWidth={1.4}
            className="mx-auto mb-3 text-ink-muted"
            aria-hidden="true"
          />
          <p className="font-serif text-base text-ink">{t.mounts.emptyTitle}</p>
          <p className="mt-1 text-xs text-ink-muted">
            {t.mounts.emptyDescription}
          </p>
          <Link
            to="/"
            className="mt-5 inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-surface px-4 py-2 text-xs font-medium text-ink transition-colors hover:bg-sunk"
          >
            {t.mounts.searchManga}
            <ArrowRight size={14} strokeWidth={1.6} aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {list.map((m) => (
            <MountCard
              key={`${m.source}-${m.slug}`}
              mount={m}
              jobId={jobByManga.get(`${m.source}::${m.slug || m.title}`)}
              onRemove={() => remove(m)}
            />
          ))}
        </div>
      )}

      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          onConfirm={confirmState.onConfirm}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  )
}

function MountCard({
  mount,
  jobId,
  onRemove,
}: {
  mount: MountSummary
  /** Matching download job (if any) used to display the local disk cover. */
  jobId?: string
  onRemove: () => void
}) {
  const { t, fmt } = useI18n()
  const { data: tree } = useAsync(
    () => (jobId ? api.getMangaTree(jobId) : Promise.resolve(null)),
    [jobId],
  )
  const cover =
    firstDiskCover(tree, jobId ?? '') ?? thumbSrc(mount.source, mount.thumbUrl)
  return (
    <div className="flex gap-4 overflow-hidden rounded-md border border-line bg-surface p-3.5 transition-colors hover:border-line-strong">
      {cover ? (
        <img
          src={cover}
          alt={mount.title}
          className="h-28 w-20 shrink-0 rounded-[3px] border border-line object-cover"
          onError={(e) => (e.currentTarget.style.display = 'none')}
        />
      ) : (
        <div className="flex h-28 w-20 shrink-0 items-center justify-center rounded-[3px] border border-line bg-sunk text-ink-muted">
          <BookOpen size={20} strokeWidth={1.4} aria-hidden="true" />
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <p className="font-serif truncate text-[15px] font-semibold text-ink" title={mount.title}>
          {mount.title}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-ink-secondary">
          <span className="flex items-center gap-1">
            <Layers size={12} strokeWidth={1.5} aria-hidden="true" />
            {mount.volumeCount}{' '}
            {mount.volumeCount === 1
              ? t.mounts.volumeSingular
              : t.mounts.volumePlural}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {mount.chapterCount}{' '}
            {mount.chapterCount === 1
              ? t.mounts.chapterSingular
              : t.mounts.chapterPlural}
          </span>
        </p>
        {mount.updatedAt && (
          <p className="mt-0.5 text-[11px] tabular-nums text-ink-muted">
            {formatDate(mount.updatedAt)}
          </p>
        )}

        <div className="mt-auto flex items-center gap-2 pt-3">
          <Link
            to="/obra/$source/$slug"
            params={{ source: mount.source, slug: mount.slug }}
            className="inline-flex items-center gap-1.5 rounded-md bg-hanko px-3 py-1.5 text-xs font-medium text-hanko-ink transition-colors hover:bg-hanko-hover"
          >
            {t.mounts.continueMount}
            <ArrowRight size={13} strokeWidth={1.6} aria-hidden="true" />
          </Link>
          <Button
            variant="ghost"
            size="sm"
            onClick={onRemove}
            className="ml-auto text-ink-muted hover:text-hanko"
            aria-label={fmt(t.mounts.removeAriaLabel, { title: mount.title })}
          >
            <Trash2 size={13} strokeWidth={1.6} aria-hidden="true" />
            {t.mounts.remove}
          </Button>
        </div>
      </div>
    </div>
  )
}
