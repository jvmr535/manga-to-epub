import { createFileRoute, Link } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FileText,
  FolderSearch,
  Layers,
  Library,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { api, type ExportFormat, type LibraryIndexEntry } from '~/api/client'
import { FormatBadges } from '~/components/ExportFormatSelector'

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
        `Sincronizado: ${summary.works} ${summary.works === 1 ? 'obra' : 'obras'} · ${summary.volumes} vol · ${summary.issues} cap${fmtSuffix}`,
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
    ? new Date(items[0].syncedAt).toLocaleString('pt-BR')
    : null

  return (
    <div className="space-y-6">
      {/* Voltar */}
      <Link
        to="/"
        className="flex w-fit items-center gap-1.5 text-sm text-[#8f877f] transition-colors hover:text-[#f6f0e4]"
      >
        <ArrowLeft size={15} aria-hidden="true" />
        Voltar
      </Link>

      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg border-2 border-[#f6f0e4]/20 bg-[#e0483e]/15 text-[#e0483e]">
            <Library size={20} aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-2xl font-black tracking-tight text-[#f6f0e4]">
              Biblioteca
            </h1>
            <p className="text-xs text-[#91887f]">
              {items.length} {items.length === 1 ? 'obra sincronizada' : 'obras sincronizadas'}
              {lastSynced ? ` · última sinc.: ${lastSynced}` : ''}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleSync()}
          disabled={syncing || !available}
          className="flex items-center gap-2 rounded-lg bg-[#e0483e] px-4 py-2 text-xs font-bold text-[#fff9f0] shadow-[3px_3px_0px_rgba(246,240,228,0.18)] transition hover:-translate-y-0.5 hover:bg-[#cf3e35] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw
            size={14}
            className={syncing ? 'animate-spin' : ''}
            aria-hidden="true"
          />
          {syncing ? 'Sincronizando…' : 'Sincronizar biblioteca'}
        </button>
      </div>

      {/* Barra da pasta central */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-[#15131a] p-3">
        <p
          className="min-w-0 flex-1 truncate rounded-lg border border-white/10 bg-[#0b0a0d] px-3 py-2 font-mono text-xs text-[#c9c0b5]"
          title={path}
        >
          {path || '(nenhuma pasta escolhida)'}
        </p>
        <button
          type="button"
          onClick={() => void handlePick()}
          disabled={picking}
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 py-2 text-xs font-medium text-[#f6f0e4] transition hover:bg-white/[0.09] disabled:opacity-50"
        >
          {picking ? (
            <Loader2 size={13} className="animate-spin" aria-hidden="true" />
          ) : (
            <FolderSearch size={13} aria-hidden="true" />
          )}
          {picking ? 'Abrindo…' : 'Trocar pasta…'}
        </button>
      </div>

      {/* Feedback de sync / erro */}
      {syncMsg && (
        <div className="rounded-xl border border-emerald-700/40 bg-emerald-950/30 px-4 py-2.5 text-xs font-medium text-emerald-300">
          {syncMsg}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-[#e0483e]/50 bg-[#e0483e]/10 px-4 py-3 text-xs text-[#ffb0aa]">
          {error}
        </div>
      )}

      {/* Pasta indisponível */}
      {path && !available && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-700/40 bg-amber-950/30 p-4 text-xs text-amber-200">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-400" />
          <div>
            <p className="font-semibold">Pasta de downloads indisponível</p>
            <p className="mt-0.5 text-amber-200/75">
              Verifique se o disco ou pasta ainda existe em <span className="font-mono">{path}</span>.
            </p>
          </div>
        </div>
      )}

      {/* Busca */}
      {!loading && items.length > 0 && (
        <div className="relative max-w-sm">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7c746c]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filtrar por obra ou autor…"
            className="w-full rounded-xl border border-white/10 bg-[#15131a] py-2 pl-9 pr-9 text-sm text-[#f6f0e4] placeholder:text-[#7c746c] focus:border-[#e0483e]/60 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Limpar busca"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[#7c746c] hover:text-white"
            >
              <X size={14} />
            </button>
          )}
        </div>
      )}

      {/* Conteúdo */}
      {loading ? (
        <div className="flex items-center gap-2 py-12 text-sm text-[#8f877f]">
          <Loader2 size={15} className="animate-spin" aria-hidden="true" />
          Carregando biblioteca…
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-white/12 py-16 text-center">
          <BookOpen
            size={28}
            className="mx-auto mb-3 text-[#6e665f]"
            aria-hidden="true"
          />
          <p className="text-sm font-semibold text-[#f6f0e4]">
            Nenhuma obra sincronizada ainda
          </p>
          <p className="mx-auto mt-1 max-w-sm text-xs text-[#8f877f]">
            Clique em <strong>Sincronizar biblioteca</strong> para indexar os
            volumes e capítulos EPUB e PDF já salvos na sua pasta de downloads.
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <p className="py-12 text-center text-sm text-[#8f877f]">
          Nenhum resultado para “{query}”.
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
            />
          ))}
        </div>
      )}
    </div>
  )
}

function findMissingInts(nums: string[]): number[] {
  const ints = Array.from(
    new Set(
      nums
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0),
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
}

function LibraryCard({ item, expanded, onToggle }: LibraryCardProps) {
  const missingVols = findMissingInts(item.volumes)
  const hasVolumes = item.volumes.length > 0
  const hasIssues = item.issues.length > 0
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
      className={`flex flex-col justify-between gap-4 rounded-xl border-2 bg-[#15131a] p-4 shadow-[4px_4px_0px_rgba(0,0,0,0.4)] transition ${
        expanded
          ? 'border-[#e0483e]/75 sm:col-span-2 lg:col-span-3'
          : missingVols.length > 0
            ? 'border-[#e0483e]/60 hover:border-[#f6f0e4]/50'
            : 'border-white/12 hover:border-[#f6f0e4]/40'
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
            <p className="text-[11px] font-bold tracking-[0.14em] text-[#e0483e] uppercase">
              {item.author}
            </p>
            <FormatBadges formats={item.formats} size="xs" />
          </div>
          <h2 className="line-clamp-2 text-base font-black tracking-tight text-[#f6f0e4] group-hover:text-white">
            {item.workName}
          </h2>
        </div>

        {/* Resumo compacto */}
        <div className="space-y-2 border-t border-white/[0.08] pt-3 text-xs">
          {hasVolumes && (
            <div className="flex items-start justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[#c9c0b5]">
                <Layers size={13} className="text-[#e0483e]" aria-hidden="true" />
                {item.volumes.length}{' '}
                {item.volumes.length === 1 ? 'volume' : 'volumes'}
              </span>
              <span className="rounded bg-white/[0.06] px-2 py-0.5 font-mono text-[11px] text-[#f6f0e4]">
                {formatRange(item.volumes, 'VOL.')}
              </span>
            </div>
          )}
          {missingVols.length > 0 && (
            <div className="flex items-start gap-1.5 rounded-lg border border-[#e0483e]/40 bg-[#e0483e]/10 px-2.5 py-1.5 text-[11px] text-[#ffb0aa]">
              <AlertTriangle
                size={12}
                className="mt-0.5 shrink-0 text-[#e0483e]"
                aria-hidden="true"
              />
              <span className="min-w-0 break-words">
                Faltando:{' '}
                <span className="font-mono font-semibold text-white">
                  VOL. {missingVols.join(', ')}
                </span>
              </span>
            </div>
          )}
          {hasIssues && (
            <div className="flex items-start justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[#c9c0b5]">
                <FileText
                  size={13}
                  className="text-[#e0483e]"
                  aria-hidden="true"
                />
                {item.issues.length}{' '}
                {item.issues.length === 1 ? 'capítulo' : 'capítulos'}
              </span>
              <span className="rounded bg-white/[0.06] px-2 py-0.5 font-mono text-[11px] text-[#f6f0e4]">
                {formatRange(item.issues, 'CAP.')}
              </span>
            </div>
          )}
          {(item.epubVolumes?.length > 0 || item.pdfVolumes?.length > 0) &&
            item.formats?.length > 1 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[0.06] pt-2 font-mono text-[10px] text-[#9c938a]">
                {item.epubVolumes?.length > 0 && (
                  <span>EPUB: {item.epubVolumes.length} vol</span>
                )}
                {item.pdfVolumes?.length > 0 && (
                  <span>PDF: {item.pdfVolumes.length} vol</span>
                )}
              </div>
            )}
        </div>

        <div className="flex items-center justify-end gap-1 pt-0.5 text-[11px] font-semibold text-[#8f877f] transition group-hover:text-[#f6f0e4]">
          {expanded ? (
            <>
              <span>Recolher</span>
              <ChevronUp size={14} aria-hidden="true" />
            </>
          ) : (
            <>
              <span>Ver volumes e capítulos</span>
              <ChevronDown size={14} aria-hidden="true" />
            </>
          )}
        </div>
      </button>

      {/* Detalhe expandido */}
      {expanded && (
        <div className="space-y-4 border-t border-white/10 pt-4">
          {/* Abas quando existem volumes e capítulos avulsos */}
          {hasVolumes && hasIssues && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setTab('volumes')}
                className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                  tab === 'volumes'
                    ? 'border-[#e0483e] bg-[#e0483e]/15 text-[#fff9f0]'
                    : 'border-white/12 bg-white/[0.03] text-[#a8a096] hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                <Layers size={13} aria-hidden="true" />
                Volumes ({item.volumes.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('issues')}
                className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                  tab === 'issues'
                    ? 'border-[#e0483e] bg-[#e0483e]/15 text-[#fff9f0]'
                    : 'border-white/12 bg-white/[0.03] text-[#a8a096] hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                <FileText size={13} aria-hidden="true" />
                Capítulos avulsos ({item.issues.length})
              </button>
            </div>
          )}

          {/* Lista de volumes com seus capítulos */}
          {tab === 'volumes' && hasVolumes && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-bold tracking-[0.12em] text-[#c9c0b5] uppercase">
                  <Layers size={13} className="text-[#e0483e]" aria-hidden="true" />
                  Volumes disponíveis ({item.volumes.length})
                </h3>
                {item.volumes.length > 1 && anyVolumeHasChapters && (
                  <button
                    type="button"
                    onClick={toggleAllVolumes}
                    className="text-[11px] font-medium text-[#9c938a] underline underline-offset-2 transition hover:text-[#f6f0e4]"
                  >
                    {openVolumes.size === item.volumes.length
                      ? 'Recolher todos'
                      : 'Expandir todos'}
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
                      className={`overflow-hidden rounded-lg border bg-[#0b0a0d] transition ${
                        isOpen
                          ? 'border-[#e0483e]/50'
                          : 'border-white/10 hover:border-white/25'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleVolume(vol)}
                        aria-expanded={isOpen}
                        className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition hover:bg-white/[0.03]"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {isOpen ? (
                            <ChevronDown
                              size={14}
                              className="shrink-0 text-[#e0483e]"
                              aria-hidden="true"
                            />
                          ) : (
                            <ChevronRight
                              size={14}
                              className="shrink-0 text-[#7c746c]"
                              aria-hidden="true"
                            />
                          )}
                          <span className="rounded bg-[#e0483e]/15 px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#ffb0aa]">
                            VOL. {vol}
                          </span>
                          <span className="truncate text-xs font-semibold text-[#f6f0e4]">
                            Volume {vol}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {chapters.length > 0 && (
                            <span className="font-mono text-[11px] text-[#9c938a]">
                              {chapters.length}{' '}
                              {chapters.length === 1 ? 'cap' : 'caps'}
                            </span>
                          )}
                          <FormatBadges formats={formats} size="xs" />
                        </div>
                      </button>

                      {isOpen && (
                        <div className="border-t border-white/[0.08] px-3 py-2.5">
                          {chapters.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {chapters.map((ch, idx) => (
                                <span
                                  key={`${vol}-${ch}-${idx}`}
                                  className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 font-mono text-[11px] text-[#f6f0e4]"
                                >
                                  {ch}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <p className="text-[11px] text-[#8f877f]">
                              {hasEpub
                                ? 'Re-sincronize a biblioteca para listar os capítulos deste volume.'
                                : 'Lista de capítulos não disponível (somente PDF).'}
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

          {/* Lista de capítulos avulsos */}
          {tab === 'issues' && hasIssues && (
            <div className="space-y-2.5">
              <h3 className="flex items-center gap-1.5 text-xs font-bold tracking-[0.12em] text-[#c9c0b5] uppercase">
                <FileText size={13} className="text-[#e0483e]" aria-hidden="true" />
                Capítulos disponíveis ({item.issues.length})
              </h3>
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
                      className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#0b0a0d] px-2.5 py-1.5"
                    >
                      <span className="font-mono text-xs font-semibold text-[#f6f0e4]">
                        CAP. {num}
                      </span>
                      <FormatBadges formats={formats} size="xs" />
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </article>
  )
}
