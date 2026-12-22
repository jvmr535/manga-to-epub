import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Layers,
  Loader2,
  Trash2,
  X,
} from 'lucide-react'
import { api, type BuildJob } from '~/api/client'
import { useDownloadEvents } from '~/api/events'

function sortBuildJobs(items: BuildJob[]): BuildJob[] {
  return [...items].sort((a, b) => {
    const aActive = a.status === 'running' || a.status === 'queued'
    const bActive = b.status === 'running' || b.status === 'queued'
    if (aActive !== bActive) return aActive ? -1 : 1
    if (aActive) return a.createdAt.localeCompare(b.createdAt)
    return b.createdAt.localeCompare(a.createdAt)
  })
}

export function BuildQueuePanel() {
  const [builds, setBuilds] = useState<BuildJob[]>([])

  const refresh = () => {
    api
      .listBuilds()
      .then((items) => setBuilds(sortBuildJobs(items)))
      .catch(() => {})
  }

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 15_000)
    return () => clearInterval(id)
  }, [])

  useDownloadEvents((e) => {
    if (e.type !== 'build_job_update' || !e.buildJob) return
    const updated = e.buildJob
    setBuilds((prev) => {
      const idx = prev.findIndex((b) => b.id === updated.id)
      const next =
        idx === -1
          ? [updated, ...prev]
          : prev.map((b) => (b.id === updated.id ? updated : b))
      return sortBuildJobs(next)
    })
  })

  if (builds.length === 0) return null

  const activeCount = builds.filter(
    (b) => b.status === 'running' || b.status === 'queued',
  ).length
  const finishedCount = builds.length - activeCount

  async function handleCancel(id: string) {
    try {
      await api.cancelBuild(id)
      refresh()
    } catch {
      // ignore
    }
  }

  async function handleClear() {
    try {
      await api.clearBuildHistory()
      refresh()
    } catch {
      // ignore
    }
  }

  return (
    <section className="space-y-2 rounded-xl border border-amber-700/40 bg-amber-950/15 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
          <Layers size={14} className="shrink-0" aria-hidden="true" />
          <span>Fila de montagem</span>
          {activeCount > 0 && (
            <span className="rounded bg-amber-900/50 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
              {activeCount} ativa{activeCount === 1 ? '' : 's'}
            </span>
          )}
        </div>
        {finishedCount > 0 && (
          <button
            type="button"
            onClick={() => void handleClear()}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[10px] text-amber-200/80 transition hover:bg-amber-900/40 hover:text-amber-100"
          >
            <Trash2 size={11} aria-hidden="true" />
            Limpar concluídas
          </button>
        )}
      </div>

      <ul className="space-y-1.5">
        {builds.map((job) => {
          const isRunning = job.status === 'running'
          const isQueued = job.status === 'queued'
          const isDone = job.status === 'completed'
          const isFailed = job.status === 'failed'
          const pct = Math.max(0, Math.min(100, Math.round(job.percent ?? 0)))

          return (
            <li
              key={job.id}
              className="space-y-1.5 rounded-lg border border-neutral-800/80 bg-neutral-950/70 px-3 py-2 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  {isRunning && (
                    <Loader2
                      size={13}
                      className="shrink-0 animate-spin text-amber-400"
                      aria-hidden="true"
                    />
                  )}
                  {isQueued && (
                    <Layers
                      size={13}
                      className="shrink-0 text-neutral-400"
                      aria-hidden="true"
                    />
                  )}
                  {isDone && (
                    <CheckCircle2
                      size={13}
                      className="shrink-0 text-emerald-400"
                      aria-hidden="true"
                    />
                  )}
                  {(isFailed || job.status === 'canceled') && (
                    <AlertTriangle
                      size={13}
                      className="shrink-0 text-red-400"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate font-medium text-neutral-100">
                    {job.workName}
                  </span>
                  <span className="shrink-0 rounded bg-neutral-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-neutral-300">
                    {job.format}
                  </span>
                  {job.volumeCount > 0 && (
                    <span className="hidden shrink-0 font-mono text-[10px] text-neutral-400 sm:inline">
                      {job.volumeCount} vol{job.volumeCount === 1 ? '' : 's'}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <span
                    className={`font-mono text-[11px] ${
                      isRunning
                        ? 'font-semibold text-amber-300'
                        : isDone
                          ? 'text-emerald-300'
                          : isFailed
                            ? 'text-red-300'
                            : 'text-neutral-400'
                    }`}
                  >
                    {isRunning
                      ? `${pct}%`
                      : isQueued
                        ? 'Na fila'
                        : isDone
                          ? 'Pronto'
                          : isFailed
                            ? 'Erro'
                            : 'Cancelada'}
                  </span>
                  {(isRunning || isQueued) && (
                    <button
                      type="button"
                      onClick={() => void handleCancel(job.id)}
                      title="Cancelar montagem"
                      aria-label={`Cancelar montagem de ${job.workName}`}
                      className="rounded p-0.5 text-neutral-400 transition hover:bg-neutral-800 hover:text-red-300"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>

              {(isRunning || isQueued || job.error || (job.files && job.files.length > 0)) && (
                <p
                  className={`truncate font-mono text-[10px] ${
                    isFailed
                      ? 'text-red-300'
                      : isDone
                        ? 'text-emerald-300/80'
                        : 'text-amber-200/75'
                  }`}
                  title={job.error || job.label || job.files?.join(', ')}
                >
                  {isFailed
                    ? job.error || job.label
                    : isDone && job.files?.length
                      ? `${job.files.length} arquivo(s): ${job.files.join(', ')}`
                      : job.label || 'Preparando montagem…'}
                </p>
              )}

              {isRunning && (
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-800"
                  role="progressbar"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-amber-500 to-yellow-400 transition-all duration-200"
                    style={{ width: `${Math.max(2, pct)}%` }}
                  />
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
