import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { AlertTriangle, BookOpen, CheckCircle2, Layers, Loader2, X } from 'lucide-react'
import { api, type BuildJob, type BuildProgress, type JobSummary } from '~/api/client'
import { useDownloadEvents } from '~/api/events'

interface LiveActivity {
  jobId: string
  title: string
  chapterNumber: string
  page: number
  totalPages: number
  completedChapters: number
  totalChapters: number
  status: 'running' | 'queued'
  buildPhase?: string
  buildPercent?: number
  buildLabel?: string
}

interface EpubToast {
  jobId: string
  message: string
}

export interface LiveError {
  id: string
  jobId: string
  chapterNumber?: string
  message: string
  at: number
}

/**
 * Compact live badge shown in the global header whenever a download is active.
 */
export function HeaderDownloadBadge() {
  const [activity, setActivity] = useState<LiveActivity | null>(null)
  const [activeBuild, setActiveBuild] = useState<BuildJob | null>(null)
  const [queuedBuildCount, setQueuedBuildCount] = useState(0)
  const [failedCount, setFailedCount] = useState(0)

  const syncBuilds = () => {
    api
      .listBuilds()
      .then((builds) => {
        const active = builds.filter(
          (b) => b.status === 'running' || b.status === 'queued',
        )
        const current =
          active.find((b) => b.status === 'running') ?? active[0] ?? null
        setActiveBuild(current)
        setQueuedBuildCount(Math.max(0, active.length - 1))
      })
      .catch(() => {})
  }

  const syncJobs = () => {
    api
      .listJobs()
      .then((jobs) => {
        setFailedCount(jobs.filter((j) => j.status === 'failed').length)
        const running =
          jobs.find((j) => j.status === 'running') ??
          jobs.find((j) => j.status === 'queued')
        if (!running) {
          setActivity(null)
          return
        }
        setActivity((prev) => ({
          jobId: running.jobId,
          title: running.title,
          chapterNumber:
            prev && prev.jobId === running.jobId ? prev.chapterNumber : '',
          page: prev && prev.jobId === running.jobId ? prev.page : 0,
          totalPages:
            prev && prev.jobId === running.jobId ? prev.totalPages : 0,
          completedChapters: running.completedChapters,
          totalChapters: running.totalChapters,
          status: running.status === 'running' ? 'running' : 'queued',
          buildPhase: running.buildPhase,
          buildPercent: running.buildPercent,
          buildLabel: running.buildLabel,
        }))
      })
      .catch(() => {})
  }

  useEffect(() => {
    syncJobs()
    syncBuilds()
    const id = setInterval(() => {
      syncJobs()
      syncBuilds()
    }, 15_000)
    return () => clearInterval(id)
  }, [])

  useDownloadEvents((e) => {
    if (e.type === 'build_job_update') {
      if (e.buildJob) {
        const bj = e.buildJob
        if (bj.status === 'running') {
          setActiveBuild(bj)
        } else {
          syncBuilds()
        }
      } else {
        syncBuilds()
      }
      return
    }
    if (e.type === 'chapter_start') {
      setActivity((prev) => ({
        jobId: e.jobId,
        title: prev?.jobId === e.jobId ? prev.title : 'Baixando…',
        chapterNumber: e.chapterNumber ?? '',
        page: 0,
        totalPages: 0,
        completedChapters: prev?.jobId === e.jobId ? prev.completedChapters : 0,
        totalChapters: prev?.jobId === e.jobId ? prev.totalChapters : 0,
        status: 'running',
      }))
      syncJobs()
    } else if (e.type === 'progress') {
      setActivity((prev) => ({
        jobId: e.jobId,
        title: prev?.jobId === e.jobId ? prev.title : 'Baixando…',
        chapterNumber: e.chapterNumber ?? prev?.chapterNumber ?? '',
        page: e.page ?? 0,
        totalPages: e.totalPages ?? 0,
        completedChapters: prev?.jobId === e.jobId ? prev.completedChapters : 0,
        totalChapters: prev?.jobId === e.jobId ? prev.totalChapters : 0,
        status: 'running',
      }))
    } else if (e.type === 'build_progress') {
      setActivity((prev) => ({
        jobId: e.jobId,
        title: prev?.jobId === e.jobId ? prev.title : 'Montando volume…',
        chapterNumber: '',
        page: e.page ?? 0,
        totalPages: e.totalPages ?? 0,
        completedChapters: prev?.jobId === e.jobId ? prev.completedChapters : 0,
        totalChapters: prev?.jobId === e.jobId ? prev.totalChapters : 0,
        status: 'running',
        buildPhase: e.phase || 'epub',
        buildPercent: e.percent ?? 0,
        buildLabel: e.message ?? 'Montando volume…',
      }))
    } else if (e.type === 'chapter_done' || e.type === 'job_done' || e.type === 'error') {
      syncJobs()
    }
  })

  const buildPill = activeBuild ? (
    <Link
      to="/downloads"
      className="hidden items-center gap-1.5 rounded-lg border border-amber-700/60 bg-amber-950/60 px-2.5 py-1.5 font-mono text-[11px] font-medium text-amber-300 transition hover:bg-amber-900/50 sm:flex"
      title={`${activeBuild.workName} — ${activeBuild.label || 'Montando…'}`}
    >
      <Layers size={12} className="shrink-0 animate-pulse" aria-hidden="true" />
      <span className="max-w-[140px] truncate">
        {activeBuild.status === 'running'
          ? `Montando ${Math.round(activeBuild.percent ?? 0)}%`
          : 'Montagem na fila'}
        {queuedBuildCount > 0 ? ` (+${queuedBuildCount})` : ''}
      </span>
    </Link>
  ) : null

  if (!activity) {
    if (buildPill) return buildPill
    if (failedCount === 0) return null
    return (
      <Link
        to="/downloads"
        className="hidden items-center gap-1.5 rounded-md border border-hanko/35 bg-hanko-soft px-2.5 py-1 text-[11px] font-medium tabular-nums text-hanko transition-colors hover:bg-hanko hover:text-hanko-ink sm:flex"
        title={`${failedCount} download(s) com erro — clique para ver`}
      >
        <AlertTriangle size={12} className="shrink-0" aria-hidden="true" />
        <span>
          {failedCount} {failedCount === 1 ? 'erro' : 'erros'}
        </span>
      </Link>
    )
  }

  const isBuilding = Boolean(activity.buildPhase)
  const label = isBuilding
    ? `Montando ${Math.round(activity.buildPercent ?? 0)}%`
    : activity.chapterNumber
      ? activity.totalPages > 0
        ? `Cap ${activity.chapterNumber} · ${activity.page}/${activity.totalPages}`
        : `Cap ${activity.chapterNumber}`
      : `${activity.completedChapters}/${activity.totalChapters}`

  return (
    <div className="hidden items-center gap-1.5 sm:flex">
      <Link
        to="/downloads"
        className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] font-medium transition ${
          isBuilding
            ? 'border-amber-700/60 bg-amber-950/60 text-amber-300 hover:bg-amber-900/50'
            : 'border-sky-700/60 bg-sky-950/60 text-sky-300 hover:bg-sky-900/50'
        }`}
        title={`${activity.title} — ${activity.buildLabel || label}`}
      >
        {isBuilding ? (
          <Layers size={12} className="shrink-0 animate-pulse" aria-hidden="true" />
        ) : (
          <Loader2 size={12} className="shrink-0 animate-spin" aria-hidden="true" />
        )}
        <span className="max-w-[140px] truncate">{label}</span>
      </Link>
      {!isBuilding && buildPill}
    </div>
  )
}

/**
 * Prominent live status panel shown at the top of /downloads while any job
 * is running/queued, plus a confirmation toast when EPUB generation finishes.
 */
export function ActiveDownloadBanner({
  jobs,
  progressMap,
  currentChapters,
  buildMap,
  epubToast,
  onDismissToast,
  errors,
  onDismissError,
  onClearErrors,
}: {
  jobs: JobSummary[]
  progressMap: Record<string, Record<string, { page: number; totalPages: number }>>
  currentChapters: Record<string, string>
  buildMap?: Record<string, BuildProgress>
  epubToast: EpubToast | null
  onDismissToast: () => void
  errors: LiveError[]
  onDismissError: (id: string) => void
  onClearErrors: () => void
}) {
  const activeJobs = jobs.filter(
    (j) => j.status === 'running' || j.status === 'queued',
  )
  const failedJobs = jobs.filter((j) => j.status === 'failed')
  const current =
    activeJobs.find((j) => j.status === 'running') ?? activeJobs[0] ?? null

  if (!current && !epubToast && errors.length === 0 && failedJobs.length === 0) {
    return null
  }

  return (
    <div className="space-y-2">
      {current && (
        (() => {
          const liveBuild: BuildProgress | null =
            buildMap?.[current.jobId] ??
            (current.buildPhase
              ? {
                  phase: current.buildPhase,
                  label: current.buildLabel ?? 'Montando volume…',
                  current: current.buildCurrent ?? 0,
                  total: current.buildTotal ?? 0,
                  percent: current.buildPercent ?? 0,
                }
              : null)
          if (liveBuild) {
            const buildPct = Math.max(0, Math.min(100, Math.round(liveBuild.percent)))
            return (
              <div className="rounded-xl border border-amber-700/60 bg-amber-950/30 p-3.5 shadow-[0_0_20px_rgba(245,158,11,0.1)]">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Layers
                        size={15}
                        className="shrink-0 animate-pulse text-amber-400"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        {current.slug ? (
                          <Link
                            to="/obra/$source/$slug"
                            params={{ source: current.source, slug: current.slug }}
                            className="block truncate text-sm font-semibold text-neutral-100 underline-offset-2 hover:text-[#e0483e] hover:underline"
                            title="Abrir página do mangá"
                          >
                            {current.title}
                          </Link>
                        ) : (
                          <p className="truncate text-sm font-semibold text-neutral-100">
                            {current.title}
                          </p>
                        )}
                        <p className="font-mono text-[11px] text-amber-300">
                          {liveBuild.label || 'Montando arquivo do volume…'}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 font-mono text-xs text-neutral-300">
                      <span className="rounded-md bg-emerald-900/40 px-2 py-0.5 text-emerald-300">
                        Download 100%
                      </span>
                      <span className="rounded-md bg-amber-900/50 px-2 py-0.5 text-amber-200">
                        Montando
                      </span>
                      <span className="font-semibold text-amber-300">
                        {buildPct}%
                      </span>
                    </div>
                  </div>
                  <div
                    className="h-2 w-full overflow-hidden rounded-full bg-neutral-800"
                    role="progressbar"
                    aria-valuenow={buildPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`Montagem do volume: ${buildPct}%`}
                  >
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-amber-500 to-yellow-400 transition-all duration-300"
                      style={{ width: `${Math.max(2, buildPct)}%` }}
                    />
                  </div>
                  <p className="font-mono text-[10px] text-amber-200/70">
                    Todos os capítulos já foram baixados. O app está empacotando as páginas no arquivo final — aguarde, não travou.
                  </p>
                </div>
              </div>
            )
          }
          const chNum = currentChapters[current.jobId] ?? ''
          const chProg = chNum
            ? progressMap[current.jobId]?.[chNum]
            : undefined
          const page = chProg?.page ?? 0
          const totalPages = chProg?.totalPages ?? 0
          const chapFrac = totalPages > 0 ? page / totalPages : 0
          const overallPct =
            current.totalChapters > 0
              ? Math.min(
                  100,
                  ((current.completedChapters + chapFrac) /
                    current.totalChapters) *
                    100,
                )
              : 0
          return (
            <div className="rounded-xl border border-sky-800/50 bg-sky-950/30 p-3.5 shadow-[0_0_20px_rgba(14,165,233,0.08)]">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Loader2
                      size={15}
                      className="shrink-0 animate-spin text-sky-400"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      {current.slug ? (
                        <Link
                          to="/obra/$source/$slug"
                          params={{ source: current.source, slug: current.slug }}
                          className="block truncate text-sm font-semibold text-neutral-100 underline-offset-2 hover:text-[#e0483e] hover:underline"
                          title="Abrir página do mangá"
                        >
                          {current.title}
                        </Link>
                      ) : (
                        <p className="truncate text-sm font-semibold text-neutral-100">
                          {current.title}
                        </p>
                      )}
                      <p className="font-mono text-[11px] text-sky-300">
                        {current.status === 'queued'
                          ? 'Na fila para iniciar…'
                          : chNum
                            ? totalPages > 0
                              ? `Baixando Cap ${chNum} — pág. ${page} de ${totalPages}`
                              : `Abrindo Cap ${chNum}…`
                            : 'Preparando próximo capítulo…'}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-mono text-xs text-neutral-300">
                    <span className="rounded-md bg-sky-900/50 px-2 py-0.5 text-sky-200">
                      {current.completedChapters}/{current.totalChapters} caps
                    </span>
                    <span className="font-semibold text-sky-300">
                      {Math.round(overallPct)}%
                    </span>
                    {activeJobs.length > 1 && (
                      <span className="text-[11px] text-neutral-500">
                        (+{activeJobs.length - 1} na fila)
                      </span>
                    )}
                  </div>
                </div>
                <div
                  className="h-2 w-full overflow-hidden rounded-full bg-neutral-800"
                  role="progressbar"
                  aria-valuenow={Math.round(overallPct)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-sky-500 to-cyan-400 transition-all duration-300"
                    style={{ width: `${Math.max(2, overallPct)}%` }}
                  />
                </div>
              </div>
            </div>
          )
        })()
      )}

      {epubToast && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-800/50 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <CheckCircle2
              size={14}
              className="shrink-0 text-emerald-400"
              aria-hidden="true"
            />
            <BookOpen
              size={13}
              className="shrink-0 text-amber-400"
              aria-hidden="true"
            />
            <span>{epubToast.message}</span>
          </div>
          <button
            type="button"
            onClick={onDismissToast}
            aria-label="Fechar aviso"
            className="rounded p-0.5 text-emerald-400/70 transition hover:bg-emerald-900/40 hover:text-emerald-200"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {failedJobs.length > 0 && errors.length === 0 && (
        <div className="flex items-center gap-2 rounded-xl border border-red-800/50 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-200">
          <AlertTriangle
            size={14}
            className="shrink-0 text-red-400"
            aria-hidden="true"
          />
          <span>
            <span className="font-semibold">
              {failedJobs.length}{' '}
              {failedJobs.length === 1
                ? 'download com erro'
                : 'downloads com erro'}
            </span>{' '}
            — abra o item abaixo para ver o motivo ou tentar novamente.
          </span>
        </div>
      )}

      {errors.length > 0 && (
        <div className="space-y-1.5 rounded-xl border border-red-800/60 bg-red-950/35 p-3 text-xs text-red-200">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-red-300">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>
                {errors.length}{' '}
                {errors.length === 1
                  ? 'erro recente no download'
                  : 'erros recentes no download'}
              </span>
            </div>
            <button
              type="button"
              onClick={onClearErrors}
              className="rounded px-1.5 py-0.5 font-mono text-[10px] text-red-300/80 transition hover:bg-red-900/40 hover:text-red-100"
            >
              Limpar
            </button>
          </div>
          <ul className="max-h-32 space-y-1 overflow-y-auto pr-1">
            {errors.map((err) => (
              <li
                key={err.id}
                className="flex items-start justify-between gap-2 rounded-lg bg-red-950/50 px-2.5 py-1.5"
              >
                <span className="min-w-0 break-words leading-snug text-red-100/90">
                  {err.chapterNumber && (
                    <span className="mr-1.5 rounded bg-red-900/60 px-1 py-0.5 font-mono text-[10px] text-red-200">
                      Cap {err.chapterNumber}
                    </span>
                  )}
                  {err.message}
                </span>
                <button
                  type="button"
                  onClick={() => onDismissError(err.id)}
                  aria-label="Dispensar erro"
                  className="shrink-0 rounded p-0.5 text-red-400/70 transition hover:bg-red-900/50 hover:text-red-100"
                >
                  <X size={12} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
