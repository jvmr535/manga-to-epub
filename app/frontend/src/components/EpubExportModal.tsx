import { useState } from 'react'
import { BookOpen, CheckCircle2, FileText, Layers, Loader2, X } from 'lucide-react'
import type { EpubDirection, EpubMode, EpubResult } from '~/api/client'

interface EpubExportModalProps {
  title: string
  /** Quantidade de volumes encontrados (0 = capítulos soltos). */
  volumeCount?: number
  onExport: (opts: {
    mode: EpubMode
    direction: EpubDirection
  }) => Promise<EpubResult>
  onClose: () => void
}

export function EpubExportModal({
  title,
  volumeCount,
  onExport,
  onClose,
}: EpubExportModalProps) {
  const [mode, setMode] = useState<EpubMode>('volume')
  const [direction, setDirection] = useState<EpubDirection>('ltr')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<EpubResult | null>(null)

  async function handleGenerate() {
    setLoading(true)
    setError(null)
    setResult(null)
    try {
      const res = await onExport({ mode, direction })
      setResult(res)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Exportar EPUB — ${title}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) onClose()
      }}
    >
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-neutral-800 bg-neutral-950 p-5 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <BookOpen
                size={17}
                className="shrink-0 text-amber-400"
                aria-hidden="true"
              />
              <h2 className="text-base font-semibold text-neutral-100">
                Gerar EPUB
              </h2>
            </div>
            <p className="mt-1 truncate text-xs text-neutral-500" title={title}>
              {title}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            aria-label="Fechar"
            className="rounded-lg p-1 text-neutral-500 transition-colors hover:bg-neutral-800 hover:text-neutral-200 disabled:opacity-40"
          >
            <X size={16} />
          </button>
        </div>

        {/* Agrupamento */}
        <div className="space-y-2">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
            Agrupamento dos arquivos
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setMode('volume')}
              disabled={loading}
              className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors ${
                mode === 'volume'
                  ? 'border-amber-500/60 bg-amber-950/30 text-neutral-100'
                  : 'border-neutral-800 bg-neutral-900/50 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200'
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Layers size={13} aria-hidden="true" />
                Por Volume
              </div>
              <span className="text-[11px] leading-snug text-neutral-500">
                {volumeCount === 0
                  ? 'Junta todos os capítulos em 1 EPUB'
                  : '1 EPUB por volume com índice de capítulos'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMode('chapter')}
              disabled={loading}
              className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors ${
                mode === 'chapter'
                  ? 'border-amber-500/60 bg-amber-950/30 text-neutral-100'
                  : 'border-neutral-800 bg-neutral-900/50 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200'
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <FileText size={13} aria-hidden="true" />
                Por Capítulo
              </div>
              <span className="text-[11px] leading-snug text-neutral-500">
                1 arquivo EPUB individual para cada capítulo
              </span>
            </button>
          </div>
        </div>

        {/* Sentido de leitura */}
        <div className="space-y-2">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
            Sentido de leitura
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setDirection('rtl')}
              disabled={loading}
              className={`rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                direction === 'rtl'
                  ? 'border-amber-500/60 bg-amber-950/30 text-neutral-100'
                  : 'border-neutral-800 bg-neutral-900/50 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200'
              }`}
            >
              ← Direita p/ Esquerda (Mangá)
            </button>
            <button
              type="button"
              onClick={() => setDirection('ltr')}
              disabled={loading}
              className={`rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                direction === 'ltr'
                  ? 'border-amber-500/60 bg-amber-950/30 text-neutral-100'
                  : 'border-neutral-800 bg-neutral-900/50 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200'
              }`}
            >
              Esquerda p/ Direita (HQ) →
            </button>
          </div>
        </div>

        {/* Erro */}
        {error && (
          <div className="rounded-xl border border-red-900/50 bg-red-950/40 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}

        {/* Sucesso */}
        {result && (
          <div className="space-y-2 rounded-xl border border-emerald-900/50 bg-emerald-950/30 p-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
              <CheckCircle2 size={14} aria-hidden="true" />
              {result.count}{' '}
              {result.count === 1 ? 'EPUB gerado' : 'EPUBs gerados'} com sucesso!
            </div>
            <p
              className="truncate font-mono text-[10px] text-emerald-200/70"
              title={result.dir}
            >
              {result.dir}
            </p>
            <ul className="max-h-28 space-y-0.5 overflow-y-auto pr-1 font-mono text-[11px] text-emerald-100/90">
              {result.files.map((f) => (
                <li key={f} className="truncate" title={f}>
                  • {f}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Ações */}
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="rounded-lg border border-neutral-800 px-3.5 py-2 text-xs text-neutral-400 transition-colors hover:bg-neutral-900 hover:text-neutral-200 disabled:opacity-40"
          >
            {result ? 'Fechar' : 'Cancelar'}
          </button>
          <button
            type="button"
            onClick={() => void handleGenerate()}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-neutral-950 transition-colors hover:bg-amber-400 disabled:opacity-50"
          >
            {loading && (
              <Loader2 size={13} className="animate-spin" aria-hidden="true" />
            )}
            {loading ? 'Gerando EPUB…' : result ? 'Gerar novamente' : 'Gerar EPUB'}
          </button>
        </div>
      </div>
    </div>
  )
}
