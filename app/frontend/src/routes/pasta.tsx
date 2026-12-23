import { createFileRoute, Link } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FileText,
  FolderSearch,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Send,
  X,
} from 'lucide-react'
import { api, type ExportFormat, type LibraryIndexEntry } from '~/api/client'
import { AssembleVolumesModal } from '~/components/AssembleVolumesModal'
import { FormatBadges } from '~/components/ExportFormatSelector'
import { SendToKindleModal } from '~/components/SendToKindleModal'
import { Button, PageHeader } from '~/components/ui'
import { useI18n } from '~/i18n'

export const Route = createFileRoute('/pasta')({
  component: BibliotecaPage,
})

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function formatRange(nums: string[], prefix: string): string {
  if (nums.length === 0) return ''
  if (nums.length === 1) return `${prefix} ${nums[0]}`
  return `${prefix} ${nums[0]}–${nums[nums.length - 1]}`
}

function formatsForItem(
  num: string,
  epubList?: string[],
  pdfList?: string[],
): ExportFormat[] {
  const out: ExportFormat[] = []
  if (epubList?.includes(num)) out.push('epub')
  if (pdfList?.includes(num)) out.push('pdf')
  return out
}

function BibliotecaPage() {
  const { t, fmt, locale } = useI18n()
  const [path, setPath] = useState('')
  const [available, setAvailable] = useState(true)
  const [items, setItems] = useState<LibraryIndexEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [assembleItem, setAssembleItem] = useState<LibraryIndexEntry | null>(null)
  const [kindleItem, setKindleItem] = useState<LibraryIndexEntry | null>(null)

  useEffect(() => {
    let alive = true
    Promise.all([api.getSettings(), api.listLibrary()])
      .then(([s, list]) => {
        if (!alive) return
        setPath(s.downloadDir || '')
        setAvailable(s.downloadDirExists)
        setItems(list)
      })
      .catch((e) => {
        if (alive) setError(errMsg(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  async function handleSync() {
    setSyncing(true)
    setError(null)
    setSyncMsg(null)
    try {
      const summary = await api.syncLibrary()
      const list = await api.listLibrary()
      setItems(list)
      const parts: string[] = []
      if (summary.epubVolumes > 0 || summary.epubIssues > 0) {
        parts.push(`EPUB: ${summary.epubVolumes} vol / ${summary.epubIssues} cap`)
      }
      if (summary.pdfVolumes > 0 || summary.pdfIssues > 0) {
        parts.push(`PDF: ${summary.pdfVolumes} vol / ${summary.pdfIssues} cap`)
      }
      const fmtSuffix = parts.length > 0 ? ` (${parts.join(' · ')})` : ''
      setSyncMsg(
        `${fmt(t.library.syncedSummary, {
          works: summary.works,
          workLabel: summary.works === 1 ? t.search.workSingular : t.search.workPlural,
          volumes: summary.volumes,
          issues: summary.issues,
        })}${fmtSuffix}`,
      )
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setSyncing(false)
    }
  }

  async function handlePick() {
    setPicking(true)
    setError(null)
    try {
      const s = await api.pickFolder()
      if (s.downloadDir) {
        setPath(s.downloadDir)
        setAvailable(s.downloadDirExists)
      }
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setPicking(false)
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (it) =>
        it.workName.toLowerCase().includes(q) ||
        it.author.toLowerCase().includes(q),
    )
  }, [items, query])

  const lastSynced = items[0]?.syncedAt
    ? new Date(items[0].syncedAt).toLocaleString(locale === 'pt-br' ? 'pt-BR' : 'en-US')
    : null

  const subtitle =
    fmt(
      items.length === 1
        ? t.library.subtitleSingular
        : t.library.subtitlePlural,
      { count: items.length },
    ) + (lastSynced ? ` · ${fmt(t.library.lastSynced, { date: lastSynced })}` : '')

  return (
    <div className="space-y-6">
      <PageHeader
        backTo="/"
        eyebrow={t.library.eyebrow}
        title={t.library.title}
        subtitle={subtitle}
        action={
          <Button
            variant="primary"
            size="sm"
            onClick={() => void handleSync()}
            disabled={syncing || !available}
          >
            <RefreshCw
              size={14}
              strokeWidth={1.6}
              className={syncing ? 'animate-spin' : ''}
              aria-hidden="true"
            />
            {syncing ? t.library.syncing : t.library.syncButton}
          </Button>
        }
      />

      {/* Downloads folder bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface p-2.5">
        <p
          className="min-w-0 flex-1 truncate rounded-[4px] border border-line bg-sunk px-3 py-2 font-mono text-xs text-ink-secondary"
          title={path}
        >
          {path || t.library.noFolder}
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void handlePick()}
          disabled={picking}
        >
          {picking ? (
            <Loader2 size={13} className="animate-spin" aria-hidden="true" />
          ) : (
            <FolderSearch size={13} strokeWidth={1.6} aria-hidden="true" />
          )}
          {picking ? t.library.openingFolder : t.library.changeFolder}
        </Button>
      </div>

      {/* Sync feedback / error */}
      {syncMsg && (
        <div className="rounded-md border border-emerald-700/25 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-300">
          {syncMsg}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-hanko/35 bg-hanko-soft px-4 py-3 text-xs text-hanko">
          {error}
        </div>
      )}

      {/* Folder unavailable */}
      {path && !available && (
        <div className="flex items-start gap-2.5 rounded-md border border-amber-700/30 bg-amber-500/10 p-4 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" />
          <div>
            <p className="font-semibold">{t.library.folderUnavailableTitle}</p>
            <p className="mt-0.5 opacity-80">
              {t.library.folderUnavailableDesc} <span className="font-mono">{path}</span>.
            </p>
          </div>
        </div>
      )}

      {/* Filter */}
      {!loading && items.length > 0 && (
        <div className="relative max-w-sm">
          <Search
            size={14}
            strokeWidth={1.6}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.library.filterPlaceholder}
            className="w-full rounded-md border border-line bg-surface py-2 pl-9 pr-9 text-sm text-ink placeholder:text-ink-muted focus:border-hanko focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={t.library.clearFilterAriaLabel}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-muted hover:text-ink"
            >
              <X size={14} />
            </button>
          )}
        </div>
      )}

      {/* Content */}
      {loading ? (
        <div className="flex items-center gap-2 py-12 text-sm text-ink-muted">
          <Loader2 size={15} className="animate-spin" aria-hidden="true" />
          {t.library.loading}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line-strong bg-surface/60 py-16 text-center">
          <BookOpen
            size={26}
            strokeWidth={1.4}
            className="mx-auto mb-3 text-ink-muted"
            aria-hidden="true"
          />
          <p className="font-serif text-base text-ink">
            {t.library.emptyTitle}
          </p>
          <p className="mx-auto mt-1 max-w-sm text-xs text-ink-muted">
            {t.library.emptyDescription}
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <p className="py-12 text-center text-sm text-ink-muted">
          {fmt(t.library.noFilterResults, { query })}
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((item) => (
            <LibraryCard
              key={item.workKey}
              item={item}
              expanded={expandedKey === item.workKey}
              onToggle={() =>
                setExpandedKey((prev) =>
                  prev === item.workKey ? null : item.workKey,
                )
              }
              onAssemble={() => setAssembleItem(item)}
              onSendKindle={() => setKindleItem(item)}
            />
          ))}
        </div>
      )}

      {assembleItem && (
        <AssembleVolumesModal
          item={assembleItem}
          onClose={() => setAssembleItem(null)}
          onBuilt={() => {
            void api.listLibrary().then(setItems).catch(() => {})
          }}
        />
      )}

      {kindleItem && (
        <SendToKindleModal
          author={kindleItem.author}
          workName={kindleItem.workName}
          onClose={() => setKindleItem(null)}
        />
      )}
    </div>
  )
}

function findMissingInts(nums: string[]): number[] {
  const ints = Array.from(
    new Set(
      nums
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n) && n >= 1)
        .map((n) => Math.floor(n)),
    ),
  ).sort((a, b) => a - b)
  if (ints.length < 2) return []
  const present = new Set(ints)
  const missing: number[] = []
  for (let i = ints[0]; i <= ints[ints.length - 1]; i++) {
    if (!present.has(i)) missing.push(i)
  }
  return missing
}

interface LibraryCardProps {
  item: LibraryIndexEntry
  expanded: boolean
  onToggle: () => void
  onAssemble: () => void
  onSendKindle: () => void
}

function LibraryCard({ item, expanded, onToggle, onAssemble, onSendKindle }: LibraryCardProps) {
  const { t, fmt } = useI18n()
  const missingVols = findMissingInts(item.volumes)
  const hasVolumes = item.volumes.length > 0
  const hasIssues = item.issues.length > 0
  const hasEpubIssues = (item.epubIssues?.length ?? 0) > 0
  const hasAnyEpub =
    (item.epubVolumes?.length ?? 0) > 0 ||
    hasEpubIssues ||
    (item.formats?.includes('epub') ?? false)
  const [tab, setTab] = useState<'volumes' | 'issues'>(
    hasVolumes ? 'volumes' : 'issues',
  )
  const [openVolumes, setOpenVolumes] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    if (!hasVolumes && hasIssues) setTab('issues')
    else if (hasVolumes && !hasIssues) setTab('volumes')
  }, [hasVolumes, hasIssues])

  const volumeChapters = item.volumeChapters ?? {}
  const anyVolumeHasChapters = item.volumes.some(
    (v) => (volumeChapters[v]?.length ?? 0) > 0,
  )

  function toggleVolume(vol: string) {
    setOpenVolumes((prev) => {
      const next = new Set(prev)
      if (next.has(vol)) next.delete(vol)
      else next.add(vol)
      return next
    })
  }

  function toggleAllVolumes() {
    if (openVolumes.size === item.volumes.length) {
      setOpenVolumes(new Set())
    } else {
      setOpenVolumes(new Set(item.volumes))
    }
  }

  return (
    <article
      className={`flex flex-col justify-between gap-4 rounded-md border bg-surface p-4 transition-colors ${
        expanded
          ? 'border-hanko sm:col-span-2 lg:col-span-3'
          : missingVols.length > 0
            ? 'border-hanko/45 hover:border-hanko'
            : 'border-line hover:border-line-strong'
      }`}
    >
      {/* Cabeçalho clicável para expandir/recolher */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="group flex w-full flex-col gap-3 text-left focus:outline-none"
      >
        <div className="space-y-1">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[11px] font-medium tracking-[0.14em] text-hanko uppercase">
              {item.author}
            </p>
            <FormatBadges formats={item.formats} size="xs" />
          </div>
          <h2 className="font-serif line-clamp-2 text-[17px] font-semibold tracking-tight text-ink group-hover:text-hanko">
            {item.workName}
          </h2>
        </div>

        {/* Resumo compacto */}
        <div className="space-y-2 border-t border-line pt-3 text-xs">
          {hasVolumes && (
            <div className="flex items-start justify-between gap-2">
              <span className="flex items-center gap-1.5 text-ink-secondary">
                <Layers size={13} strokeWidth={1.5} className="text-hanko" aria-hidden="true" />
                {item.volumes.length}{' '}
                {item.volumes.length === 1
                  ? t.library.volumeSingular
                  : t.library.volumePlural}
              </span>
              <span className="rounded-[3px] bg-sunk px-2 py-0.5 text-[11px] tabular-nums text-ink">
                {formatRange(item.volumes, 'VOL.')}
              </span>
            </div>
          )}
          {missingVols.length > 0 && (
            <div className="flex items-start gap-1.5 rounded-[4px] border border-hanko/30 bg-hanko-soft px-2.5 py-1.5 text-[11px] text-hanko">
              <AlertTriangle
                size={12}
                strokeWidth={1.6}
                className="mt-0.5 shrink-0"
                aria-hidden="true"
              />
              <span className="min-w-0 break-words">
                {t.library.missingPrefix}{' '}
                <span className="font-semibold tabular-nums">
                  VOL. {missingVols.join(', ')}
                </span>
              </span>
            </div>
          )}
          {hasIssues && (
            <div className="flex items-start justify-between gap-2">
              <span className="flex items-center gap-1.5 text-ink-secondary">
                <FileText
                  size={13}
                  strokeWidth={1.5}
                  className="text-hanko"
                  aria-hidden="true"
                />
                {item.issues.length}{' '}
                {item.issues.length === 1
                  ? t.library.chapterSingular
                  : t.library.chapterPlural}
              </span>
              <span className="rounded-[3px] bg-sunk px-2 py-0.5 text-[11px] tabular-nums text-ink">
                {formatRange(item.issues, 'CAP.')}
              </span>
            </div>
          )}
          {(item.epubVolumes?.length > 0 || item.pdfVolumes?.length > 0) &&
            item.formats?.length > 1 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2 text-[10px] tabular-nums text-ink-muted">
                {item.epubVolumes?.length > 0 && (
                  <span>EPUB: {item.epubVolumes.length} vol</span>
                )}
                {item.pdfVolumes?.length > 0 && (
                  <span>PDF: {item.pdfVolumes.length} vol</span>
                )}
              </div>
            )}
        </div>

        <div className="flex items-center justify-end gap-1 pt-0.5 text-[11px] font-medium text-ink-muted transition-colors group-hover:text-ink">
          {expanded ? (
            <>
              <span>{t.library.collapseDetails}</span>
              <ChevronUp size={14} aria-hidden="true" />
            </>
          ) : (
            <>
              <span>{t.library.expandDetails}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </>
          )}
        </div>
      </button>

      {/* Ação rápida sempre visível no card (sem precisar expandir) */}
      {!expanded && hasAnyEpub && (
        <div className="flex items-center justify-end border-t border-line pt-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={(e) => {
              e.stopPropagation()
              onSendKindle()
            }}
          >
            <Send size={13} strokeWidth={1.6} aria-hidden="true" />
            Enviar p/ Kindle
          </Button>
        </div>
      )}

      {/* Expanded details */}
      {expanded && (
        <div className="space-y-4 border-t border-line pt-4">
          {hasVolumes && hasIssues && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setTab('volumes')}
                className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                  tab === 'volumes'
                    ? 'border-hanko bg-hanko-soft text-hanko'
                    : 'border-line bg-sunk text-ink-secondary hover:border-line-strong hover:text-ink'
                }`}
              >
                <Layers size={13} strokeWidth={1.5} aria-hidden="true" />
                {fmt(t.library.volumesTab, { count: item.volumes.length })}
              </button>
              <button
                type="button"
                onClick={() => setTab('issues')}
                className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                  tab === 'issues'
                    ? 'border-hanko bg-hanko-soft text-hanko'
                    : 'border-line bg-sunk text-ink-secondary hover:border-line-strong hover:text-ink'
                }`}
              >
                <FileText size={13} strokeWidth={1.5} aria-hidden="true" />
                {fmt(t.library.issuesTab, { count: item.issues.length })}
              </button>
            </div>
          )}

          {tab === 'volumes' && hasVolumes && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-[0.12em] text-ink-secondary uppercase">
                  <Layers size={13} strokeWidth={1.5} className="text-hanko" aria-hidden="true" />
                  {fmt(t.library.availableVolumes, { count: item.volumes.length })}
                </h3>
                {item.volumes.length > 1 && anyVolumeHasChapters && (
                  <button
                    type="button"
                    onClick={toggleAllVolumes}
                    className="text-[11px] font-medium text-ink-muted underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink"
                  >
                    {openVolumes.size === item.volumes.length
                      ? t.library.collapseAll
                      : t.library.expandAll}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {item.volumes.map((vol) => {
                  const isOpen = openVolumes.has(vol)
                  const chapters = volumeChapters[vol] ?? []
                  const formats = formatsForItem(
                    vol,
                    item.epubVolumes,
                    item.pdfVolumes,
                  )
                  const hasEpub = formats.includes('epub')
                  return (
                    <div
                      key={vol}
                      className={`overflow-hidden rounded-md border bg-paper transition-colors ${
                        isOpen
                          ? 'border-hanko/50'
                          : 'border-line hover:border-line-strong'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleVolume(vol)}
                        aria-expanded={isOpen}
                        className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-sunk/60"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {isOpen ? (
                            <ChevronDown
                              size={14}
                              className="shrink-0 text-hanko"
                              aria-hidden="true"
                            />
                          ) : (
                            <ChevronRight
                              size={14}
                              className="shrink-0 text-ink-muted"
                              aria-hidden="true"
                            />
                          )}
                          <span className="rounded-[3px] bg-hanko-soft px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-hanko">
                            VOL. {vol}
                          </span>
                          <span className="truncate text-xs font-medium text-ink">
                            {fmt(t.library.volumeLabel, { vol })}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {chapters.length > 0 && (
                            <span className="text-[11px] tabular-nums text-ink-muted">
                              {chapters.length}{' '}
                              {chapters.length === 1
                                ? t.library.capShort
                                : t.library.capsShort}
                            </span>
                          )}
                          <FormatBadges formats={formats} size="xs" />
                        </div>
                      </button>

                      {isOpen && (
                        <div className="border-t border-line px-3 py-2.5">
                          {chapters.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {chapters.map((ch, idx) => (
                                <span
                                  key={`${vol}-${ch}-${idx}`}
                                  className="rounded-[3px] border border-line bg-surface px-2 py-1 text-[11px] tabular-nums text-ink"
                                >
                                  {ch}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <p className="text-[11px] text-ink-muted">
                              {hasEpub
                                ? t.library.resyncHint
                                : t.library.pdfOnlyHint}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {tab === 'issues' && hasIssues && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-[0.12em] text-ink-secondary uppercase">
                  <FileText size={13} strokeWidth={1.5} className="text-hanko" aria-hidden="true" />
                  {fmt(t.library.availableIssues, { count: item.issues.length })}
                </h3>
                {hasEpubIssues && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={onAssemble}
                  >
                    <Layers size={13} strokeWidth={1.6} aria-hidden="true" />
                    {t.library.assembleButton}
                  </Button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {item.issues.map((num) => {
                  const formats = formatsForItem(
                    num,
                    item.epubIssues,
                    item.pdfIssues,
                  )
                  return (
                    <div
                      key={num}
                      className="flex items-center gap-2 rounded-md border border-line bg-paper px-2.5 py-1.5"
                    >
                      <span className="text-xs font-medium tabular-nums text-ink">
                        CAP. {num}
                      </span>
                      <FormatBadges formats={formats} size="xs" />
                    </div>
                  )
                })}
              </div>
            </div>
          )}
          {(hasAnyEpub || (hasIssues && hasEpubIssues && tab === 'volumes')) && (
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
              {hasAnyEpub && (
                <Button variant="secondary" size="sm" onClick={onSendKindle}>
                  <Send size={13} strokeWidth={1.6} aria-hidden="true" />
                  Enviar p/ Kindle
                </Button>
              )}
              {hasIssues && hasEpubIssues && tab === 'volumes' && (
                <Button variant="secondary" size="sm" onClick={onAssemble}>
                  <Layers size={13} strokeWidth={1.6} aria-hidden="true" />
                  {t.library.assembleButton}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  )
}
