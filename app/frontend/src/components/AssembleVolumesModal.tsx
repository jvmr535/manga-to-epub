import { Link } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  Info,
  Layers,
  Loader2,
  RefreshCw,
  Scissors,
  Search,
  Undo2,
  X,
} from 'lucide-react'
import {
  api,
  type BuildProgress,
  type Chapter,
  type LibraryIndexEntry,
  type SearchLang,
  type SearchResult,
  type SearchSource,
  type VolumeAssemblyItem,
  type VolumeAssemblyPlan,
} from '~/api/client'
import { ExportFormatSelector } from '~/components/ExportFormatSelector'
import { Button } from '~/components/ui'
import { useI18n } from '~/i18n'
import { setExportFormat, useExportFormat } from '~/lib/exportFormatStore'
import { splitChaptersInHalf, splitVolumeName } from '~/lib/volumeName'
import { thumbSrc } from '~/utils/img'

interface DisplayVolumeItem extends VolumeAssemblyItem {
  parentNumber?: string
  parentLabel?: string
}

interface AssembleVolumesModalProps {
  item: LibraryIndexEntry
  onClose: () => void
  onBuilt: () => void
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function normalizeTitle(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

export function AssembleVolumesModal({
  item,
  onClose,
  onBuilt,
}: AssembleVolumesModalProps) {
  const { t, fmt } = useI18n()
  const exportFormat = useExportFormat()

  const [source, setSource] = useState<SearchSource>(() => {
    if (typeof window === 'undefined') return 'mangadex'
    return window.localStorage.getItem('mm_search_source') === 'comickz'
      ? 'comickz'
      : 'mangadex'
  })
  const [lang, setLang] = useState<SearchLang>(() => {
    if (typeof window === 'undefined') return 'pt-br'
    return window.localStorage.getItem('mm_search_lang') === 'en'
      ? 'en'
      : 'pt-br'
  })

  const [query, setQuery] = useState(item.workName)
  const [searching, setSearching] = useState(false)
  const [matches, setMatches] = useState<SearchResult[] | null>(null)
  const [selectedMatch, setSelectedMatch] = useState<SearchResult | null>(null)

  const [analyzing, setAnalyzing] = useState(false)
  const [plan, setPlan] = useState<VolumeAssemblyPlan | null>(null)
  const [selectedVols, setSelectedVols] = useState<Set<string>>(() => new Set())
  const [splitVols, setSplitVols] = useState<Set<string>>(() => new Set())

  const [building, setBuilding] = useState(false)
  const [buildProgress, setBuildProgress] = useState<BuildProgress | null>(null)
  const [downloadingMissing, setDownloadingMissing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [buildMsg, setBuildMsg] = useState<string | null>(null)
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null)

  // Close on Escape
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function runAnalyze(
    targetSource: SearchSource,
    targetSlug: string,
    targetLang: SearchLang,
  ) {
    setAnalyzing(true)
    setError(null)
    setBuildMsg(null)
    try {
      const res = await api.analyzeAssembleVolumes({
        author: item.author,
        workName: item.workName,
        source: targetSource,
        slug: targetSlug,
        lang: targetLang,
      })
      setPlan(res)
      setSplitVols(new Set())
      // Pre-select complete volumes that do not already exist in Volumes/
      const initial = new Set<string>()
      for (const v of res.volumes) {
        if (v.status === 'complete' && !v.alreadyExists) {
          initial.add(v.number)
        }
      }
      setSelectedVols(initial)
    } catch (e) {
      setError(errMsg(e))
      setPlan(null)
    } finally {
      setAnalyzing(false)
    }
  }

  async function runSearch(
    targetSource = source,
    targetLang = lang,
    targetQuery = query,
  ) {
    const q = targetQuery.trim()
    if (!q) return
    setSearching(true)
    setError(null)
    setMatches(null)
    setSelectedMatch(null)
    setPlan(null)
    setBuildMsg(null)
    setDownloadMsg(null)
    try {
      const res = await api.search(targetSource, q, targetLang)
      setMatches(res)
      const normWork = normalizeTitle(item.workName)
      const exact = res.find((r) => normalizeTitle(r.title) === normWork)
      if (exact) {
        setSelectedMatch(exact)
        void runAnalyze(targetSource, exact.slug, targetLang)
      }
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setSearching(false)
    }
  }

  // Initial search when modal opens
  useEffect(() => {
    void runSearch(source, lang, item.workName)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.workName, item.author])

  function handleChangeSource(next: SearchSource) {
    setSource(next)
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('mm_search_source', next)
    }
    void runSearch(next, lang, query)
  }

  function handleChangeLang(next: SearchLang) {
    setLang(next)
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('mm_search_lang', next)
    }
    if (selectedMatch) {
      void runAnalyze(source, selectedMatch.slug, next)
    } else {
      void runSearch(source, next, query)
    }
  }

  const displayVolumes = useMemo<DisplayVolumeItem[]>(() => {
    if (!plan) return []
    const out: DisplayVolumeItem[] = []
    for (const v of plan.volumes) {
      if (splitVols.has(v.number) && v.localChapters.length >= 2) {
        const [firstHalf, secondHalf] = splitChaptersInHalf(v.localChapters)
        const [num1, num2] = splitVolumeName(v.number)
        const [label1, label2] = splitVolumeName(v.label)
        const [tag1, tag2] = splitVolumeName(v.tag)
        const existingSet = new Set(plan.existingVolumes)
        out.push(
          {
            ...v,
            number: num1,
            label: label1,
            tag: tag1,
            localChapters: firstHalf,
            expectedChapters: firstHalf,
            missingChapters: [],
            status: v.status,
            alreadyExists: existingSet.has(num1),
            parentNumber: v.number,
            parentLabel: v.label,
          },
          {
            ...v,
            number: num2,
            label: label2,
            tag: tag2,
            localChapters: secondHalf,
            expectedChapters: secondHalf,
            missingChapters: [],
            status: v.status,
            alreadyExists: existingSet.has(num2),
            parentNumber: v.number,
            parentLabel: v.label,
          },
        )
      } else {
        out.push(v)
      }
    }
    return out
  }, [plan, splitVols])

  function toggleVol(num: string) {
    setSelectedVols((prev) => {
      const next = new Set(prev)
      if (next.has(num)) next.delete(num)
      else next.add(num)
      return next
    })
  }

  function handleSplitVol(num: string) {
    const [num1, num2] = splitVolumeName(num)
    setSplitVols((prev) => {
      const next = new Set(prev)
      next.add(num)
      return next
    })
    setSelectedVols((prev) => {
      const next = new Set(prev)
      if (next.delete(num)) {
        next.add(num1)
        next.add(num2)
      }
      return next
    })
  }

  function handleUnsplitVol(parentNum: string) {
    const [num1, num2] = splitVolumeName(parentNum)
    setSplitVols((prev) => {
      const next = new Set(prev)
      next.delete(parentNum)
      return next
    })
    setSelectedVols((prev) => {
      const next = new Set(prev)
      const hadAny = next.delete(num1) || next.delete(num2)
      if (hadAny) next.add(parentNum)
      return next
    })
  }

  function selectAllReady() {
    if (!plan) return
    setSelectedVols(
      new Set(
        displayVolumes
          .filter((v) => v.status === 'complete' && !v.alreadyExists)
          .map((v) => v.number),
      ),
    )
  }

  async function handleDownloadMissing(chapters: Chapter[], scopeKey: string) {
    if (!plan || chapters.length === 0) return
    setDownloadingMissing(scopeKey)
    setError(null)
    setDownloadMsg(null)
    try {
      await api.createJob({
        source: plan.source,
        slug: plan.slug,
        title: item.workName,
        order: 'asc',
        chapters: chapters.map((c) => ({
          id: c.id,
          number: c.number,
          url: c.url,
          title: c.title,
        })),
        epubMode: 'chapter',
        epubDirection: 'ltr',
        exportFormat: 'epub',
        metadata: plan.manga,
      })
      setDownloadMsg(
        fmt(t.library.assembleDownloadingQueued, { count: chapters.length }),
      )
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setDownloadingMissing(null)
    }
  }

  async function handleBuild() {
    if (!plan || selectedVols.size === 0) return
    setBuilding(true)
    setError(null)
    setBuildMsg(null)
    try {
      const chosen = displayVolumes.filter(
        (v) => selectedVols.has(v.number) && v.localChapters.length > 0,
      )
      await api.enqueueAssemble({
        author: item.author,
        workName: item.workName,
        volumes: chosen.map((v) => ({
          number: v.number,
          label: v.label,
          chapters: v.localChapters,
        })),
        direction: 'ltr',
        format: exportFormat,
        metadata: plan.manga,
      })
      setBuildMsg(
        `Montagem de ${chosen.length} ${chosen.length === 1 ? 'volume' : 'volumes'} adicionada à fila em background! Você pode fechar esta janela ou continuar navegando.`,
      )
      setSelectedVols(new Set())
      onBuilt()
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBuilding(false)
      setBuildProgress(null)
    }
  }

  const readyCount = useMemo(
    () => (plan ? plan.volumes.filter((v) => v.status === 'complete').length : 0),
    [plan],
  )

  const allMissingChapters = useMemo(() => {
    if (!plan) return []
    const seen = new Set<string>()
    const out: Chapter[] = []
    for (const v of plan.volumes) {
      // Only offer bulk download for volumes where user already has at least one chapter (partial volumes)
      if (v.status !== 'partial') continue
      for (const ch of v.missingChapters) {
        if (!seen.has(ch.id)) {
          seen.add(ch.id)
          out.push(ch)
        }
      }
    }
    return out
  }, [plan])

  const sourceLabel = source === 'comickz' ? 'ComickZ' : 'MangaDex'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="assemble-volumes-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <p className="text-[11px] font-medium tracking-[0.14em] text-hanko uppercase">
              {item.author} · {item.workName}
            </p>
            <h2
              id="assemble-volumes-title"
              className="mt-0.5 font-serif text-lg font-semibold text-ink"
            >
              {t.library.assembleTitle}
            </h2>
            <p className="mt-1 text-xs text-ink-muted">
              {t.library.assembleSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.library.assembleClose}
            className="rounded-md p-1.5 text-ink-muted transition-colors hover:bg-sunk hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Tracker controls */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[auto_auto_1fr_auto]">
            <select
              value={source}
              onChange={(e) => handleChangeSource(e.target.value as SearchSource)}
              aria-label={t.library.assembleSourceLabel}
              className="rounded-md border border-line bg-paper px-3 py-2 text-xs font-medium text-ink focus:border-hanko focus:outline-none"
            >
              <option value="mangadex">MangaDex</option>
              <option value="comickz">ComickZ</option>
            </select>
            <select
              value={lang}
              onChange={(e) => handleChangeLang(e.target.value as SearchLang)}
              aria-label={t.library.assembleLangLabel}
              className="rounded-md border border-line bg-paper px-3 py-2 text-xs font-medium text-ink focus:border-hanko focus:outline-none"
            >
              <option value="pt-br">PT-BR</option>
              <option value="en">EN</option>
            </select>
            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void runSearch()
                }}
                placeholder={t.library.assembleSearchPlaceholder}
                className="w-full rounded-md border border-line bg-paper py-2 pl-9 pr-3 text-xs text-ink placeholder:text-ink-muted focus:border-hanko focus:outline-none"
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void runSearch()}
              disabled={searching}
            >
              {searching ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Search size={13} />
              )}
              {searching ? t.library.assembleSearching : t.library.assembleSearchButton}
            </Button>
          </div>

          {/* Alerts */}
          {error && (
            <div className="rounded-md border border-hanko/35 bg-hanko-soft px-3.5 py-2.5 text-xs text-hanko">
              {error}
            </div>
          )}
          {building && buildProgress && (
            <div className="space-y-2 rounded-md border border-amber-700/40 bg-amber-500/10 px-3.5 py-3 text-xs text-amber-900 dark:text-amber-200">
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2 font-medium">
                  <Loader2 size={14} className="shrink-0 animate-spin" />
                  <span className="truncate">
                    {buildProgress.label || t.library.assembleBuilding}
                  </span>
                </span>
                <span className="shrink-0 font-mono font-semibold tabular-nums">
                  {Math.max(0, Math.min(100, Math.round(buildProgress.percent)))}%
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full bg-amber-950/15 dark:bg-black/30"
                role="progressbar"
                aria-valuenow={Math.max(0, Math.min(100, Math.round(buildProgress.percent)))}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full rounded-full bg-gradient-to-r from-amber-500 to-yellow-400 transition-all duration-200"
                  style={{
                    width: `${Math.max(2, Math.min(100, buildProgress.percent))}%`,
                  }}
                />
              </div>
            </div>
          )}
          {buildMsg && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-700/25 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-300">
              <span className="flex items-start gap-2">
                <CheckCircle2 size={15} className="mt-0.5 shrink-0" />
                <span>{buildMsg}</span>
              </span>
              <Link
                to="/downloads"
                onClick={onClose}
                className="shrink-0 font-semibold underline underline-offset-2 hover:text-ink"
              >
                {t.library.assembleGoToDownloads}
              </Link>
            </div>
          )}
          {downloadMsg && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-sky-700/25 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-900 dark:text-sky-200">
              <span className="flex items-center gap-2">
                <Download size={14} className="shrink-0" />
                {downloadMsg}
              </span>
              <Link
                to="/downloads"
                className="font-semibold underline underline-offset-2 hover:text-ink"
              >
                {t.library.assembleGoToDownloads}
              </Link>
            </div>
          )}

          {/* Match selector */}
          {!searching && matches && matches.length === 0 && (
            <p className="rounded-md border border-dashed border-line-strong bg-sunk/40 px-4 py-6 text-center text-xs text-ink-muted">
              {fmt(t.library.assembleNoMatches, { query, source: sourceLabel })}
            </p>
          )}

          {!plan && !analyzing && matches && matches.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-ink-secondary">
                {t.library.assembleSelectMatch}
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {matches.slice(0, 6).map((m) => (
                  <button
                    key={m.slug}
                    type="button"
                    onClick={() => {
                      setSelectedMatch(m)
                      void runAnalyze(source, m.slug, lang)
                    }}
                    className={`flex items-center gap-3 rounded-md border p-2 text-left transition-colors ${
                      selectedMatch?.slug === m.slug
                        ? 'border-hanko bg-hanko-soft'
                        : 'border-line bg-paper hover:border-line-strong'
                    }`}
                  >
                    {m.thumbUrl ? (
                      <img
                        src={thumbSrc(source, m.thumbUrl)}
                        alt={m.title}
                        className="h-12 w-9 shrink-0 rounded-[2px] border border-line object-cover"
                      />
                    ) : (
                      <div className="h-12 w-9 shrink-0 rounded-[2px] border border-line bg-sunk" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-ink">
                        {m.title}
                      </p>
                      <p className="text-[11px] text-ink-muted">
                        {m.year ? `${m.year} · ` : ''}
                        {m.status || sourceLabel}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Analyzing spinner */}
          {(searching || analyzing) && (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-ink-muted">
              <Loader2 size={15} className="animate-spin" />
              {searching ? t.library.assembleSearching : t.library.assembleAnalyzing}
            </div>
          )}

          {/* Analysis plan */}
          {!analyzing && plan && (
            <div className="space-y-3">
              {/* Summary bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-sunk/60 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-ink">{plan.title}</span>
                  <span className="rounded-[3px] bg-surface px-2 py-0.5 text-[11px] tabular-nums text-ink-secondary">
                    {fmt(t.library.assembleLocalCount, {
                      count: plan.localIssues.length,
                    })}
                  </span>
                  <span className="rounded-[3px] bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium tabular-nums text-emerald-800 dark:text-emerald-300">
                    {fmt(t.library.assembleReadyCount, { count: readyCount })}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {allMissingChapters.length > 0 && (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={downloadingMissing !== null}
                      onClick={() =>
                        void handleDownloadMissing(allMissingChapters, 'all')
                      }
                    >
                      {downloadingMissing === 'all' ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Download size={12} />
                      )}
                      {fmt(t.library.assembleDownloadAllMissing, {
                        count: allMissingChapters.length,
                      })}
                    </Button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      selectedMatch && void runAnalyze(source, selectedMatch.slug, lang)
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted hover:text-ink"
                  >
                    <RefreshCw size={12} />
                    {t.library.assembleReanalyze}
                  </button>
                </div>
              </div>

              {/* PDF-only notice */}
              {plan.pdfOnlyIssues.length > 0 && (
                <div className="flex items-start gap-2 rounded-md border border-amber-700/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                  <span>
                    {fmt(t.library.assemblePdfOnlyNotice, {
                      count: plan.pdfOnlyIssues.length,
                      chapters: plan.pdfOnlyIssues.map((c) => `CAP. ${c}`).join(', '),
                    })}
                  </span>
                </div>
              )}

              {/* Unmapped local chapters notice */}
              {plan.unmappedLocal.length > 0 && (
                <div className="flex items-start gap-2 rounded-md border border-line bg-paper px-3 py-2 text-[11px] text-ink-secondary">
                  <Info size={13} className="mt-0.5 shrink-0 text-ink-muted" />
                  <span>
                    {fmt(t.library.assembleUnmappedNotice, {
                      chapters: plan.unmappedLocal.map((c) => `CAP. ${c}`).join(', '),
                    })}
                  </span>
                </div>
              )}

              {/* Selection helpers */}
              {plan.volumes.length > 0 && (
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-ink-muted">
                    {t.library.assembleIssuesPreservedNote}
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={selectAllReady}
                      className="font-medium text-ink-secondary underline decoration-line-strong underline-offset-2 hover:text-ink"
                    >
                      {t.library.assembleSelectAllReady}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedVols(new Set())}
                      className="font-medium text-ink-muted hover:text-ink"
                    >
                      {t.library.assembleClearSelection}
                    </button>
                  </div>
                </div>
              )}

              {/* Volume list */}
              {plan.volumes.length === 0 ? (
                <p className="rounded-md border border-dashed border-line-strong bg-sunk/40 px-4 py-6 text-center text-xs text-ink-muted">
                  {t.library.assembleNoVolumes}
                </p>
              ) : (
                <div className="space-y-2">
                  {displayVolumes.map((vol) => (
                    <VolumePlanRow
                      key={vol.number}
                      vol={vol}
                      selected={selectedVols.has(vol.number)}
                      downloading={downloadingMissing === vol.number}
                      onToggle={() => toggleVol(vol.number)}
                      onSplit={
                        !vol.parentNumber && vol.localChapters.length >= 2
                          ? () => handleSplitVol(vol.number)
                          : undefined
                      }
                      onUnsplit={
                        vol.parentNumber
                          ? () => handleUnsplitVol(vol.parentNumber!)
                          : undefined
                      }
                      onDownloadMissing={() =>
                        void handleDownloadMissing(vol.missingChapters, vol.number)
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-sunk/40 px-5 py-3">
          <ExportFormatSelector
            value={exportFormat}
            onChange={setExportFormat}
            compact
          />
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              {t.library.assembleClose}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!plan || selectedVols.size === 0 || building}
              onClick={() => void handleBuild()}
            >
              {building ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Layers size={13} />
              )}
              {building
                ? `${t.library.assembleBuilding} ${Math.max(0, Math.min(100, Math.round(buildProgress?.percent ?? 0)))}%`
                : fmt(t.library.assembleSubmit, { count: selectedVols.size })}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function VolumePlanRow({
  vol,
  selected,
  downloading,
  onToggle,
  onSplit,
  onUnsplit,
  onDownloadMissing,
}: {
  vol: DisplayVolumeItem
  selected: boolean
  downloading: boolean
  onToggle: () => void
  onSplit?: () => void
  onUnsplit?: () => void
  onDownloadMissing: () => void
}) {
  const { t, fmt } = useI18n()
  const canAssemble = vol.localChapters.length > 0

  return (
    <div
      className={`rounded-md border p-3 transition-colors ${
        selected
          ? 'border-hanko bg-hanko-soft/40'
          : vol.status === 'partial'
            ? 'border-amber-700/35 bg-paper'
            : 'border-line bg-paper'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          className={`flex items-center gap-2.5 ${canAssemble ? 'cursor-pointer' : 'opacity-60'}`}
        >
          <input
            type="checkbox"
            checked={selected}
            disabled={!canAssemble}
            onChange={onToggle}
            className="h-3.5 w-3.5 accent-[#e0483e]"
          />
          <span className="rounded-[3px] bg-hanko-soft px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-hanko">
            {vol.tag}
          </span>
          <span className="text-xs font-semibold text-ink">{vol.label}</span>
          {vol.status === 'complete' && (
            <span className="inline-flex items-center gap-1 rounded-[3px] bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 dark:text-emerald-300">
              <Check size={10} />
              {t.library.assembleStatusComplete}
            </span>
          )}
          {vol.status === 'partial' && (
            <span className="inline-flex items-center gap-1 rounded-[3px] bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
              <AlertTriangle size={10} />
              {t.library.assembleStatusPartial}
            </span>
          )}
          {vol.status === 'missing' && (
            <span className="rounded-[3px] bg-sunk px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
              {t.library.assembleStatusMissing}
            </span>
          )}
          {vol.alreadyExists && (
            <span className="rounded-[3px] border border-line bg-surface px-1.5 py-0.5 text-[10px] text-ink-muted">
              {t.library.assembleAlreadyExists}
            </span>
          )}
        </label>

        <div className="flex flex-wrap items-center gap-1.5">
          {onSplit && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onSplit}
              title={fmt(t.library.assembleSplitVolumeTitle, {
                first: splitVolumeName(vol.label)[0],
                second: splitVolumeName(vol.label)[1],
              })}
            >
              <Scissors size={12} />
              {t.library.assembleSplitVolume}
            </Button>
          )}
          {onUnsplit && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onUnsplit}
              title={fmt(t.library.assembleUnsplitVolumeTitle, {
                name: vol.parentLabel ?? vol.parentNumber ?? '',
              })}
            >
              <Undo2 size={12} />
              {t.library.assembleUnsplitVolume}
            </Button>
          )}
          {vol.missingChapters.length > 0 && (
            <Button
              variant="secondary"
              size="sm"
              disabled={downloading}
              onClick={onDownloadMissing}
            >
              {downloading ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Download size={12} />
              )}
              {fmt(t.library.assembleDownloadMissing, {
                count: vol.missingChapters.length,
              })}
            </Button>
          )}
        </div>
      </div>

      <div className="mt-2 space-y-1.5 pl-6 text-[11px]">
        {vol.localChapters.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 font-medium text-ink-muted">
              {t.library.assemblePresentPrefix}
            </span>
            {vol.localChapters.map((c) => (
              <span
                key={`loc-${c}`}
                className="rounded-[3px] border border-emerald-700/25 bg-emerald-500/10 px-1.5 py-0.5 tabular-nums text-emerald-800 dark:text-emerald-300"
              >
                {c}
              </span>
            ))}
          </div>
        )}
        {vol.missingChapters.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 font-medium text-hanko">
              {t.library.assembleMissingPrefix}
            </span>
            {vol.missingChapters.map((c) => (
              <span
                key={`mis-${c.id}`}
                className="rounded-[3px] border border-hanko/30 bg-hanko-soft px-1.5 py-0.5 tabular-nums text-hanko"
              >
                {c.number}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
