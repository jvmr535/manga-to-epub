import { createFileRoute, Link } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  FileText,
  FolderSearch,
  Layers,
  Library,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { api, type LibraryIndexEntry } from '~/api/client'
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
            <LibraryCard key={item.workKey} item={item} />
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

function LibraryCard({ item }: { item: LibraryIndexEntry }) {
  const missingVols = findMissingInts(item.volumes)
  return (
    <div
      className={`flex flex-col justify-between gap-4 rounded-xl border-2 bg-[#15131a] p-4 shadow-[4px_4px_0px_rgba(0,0,0,0.4)] transition hover:border-[#f6f0e4]/40 ${
        missingVols.length > 0 ? 'border-[#e0483e]/60' : 'border-white/12'
      }`}
    >
      <div className="space-y-1">
        <div className="flex items-start justify-between gap-2">
          <p className="text-[11px] font-bold tracking-[0.14em] text-[#e0483e] uppercase">
            {item.author}
          </p>
          <FormatBadges formats={item.formats} size="xs" />
        </div>
        <h2 className="line-clamp-2 text-base font-black tracking-tight text-[#f6f0e4]">
          {item.workName}
        </h2>
      </div>

      <div className="space-y-2 border-t border-white/[0.08] pt-3 text-xs">
        {item.volumes.length > 0 && (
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
        {item.issues.length > 0 && (
          <div className="flex items-start justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[#c9c0b5]">
              <FileText size={13} className="text-[#e0483e]" aria-hidden="true" />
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
    </div>
  )
}
