import { useState } from 'react'
import { BookOpen, CheckCircle2, Loader2, X } from 'lucide-react'
import type {
  EpubDirection,
  EpubMode,
  EpubResult,
  ExportFormat,
} from '~/api/client'
import { ExportFormatSelector } from '~/components/ExportFormatSelector'
import { formatLabel, useExportFormat } from '~/lib/exportFormatStore'

interface EpubExportModalProps {
  title: string
  /** Quantidade de volumes encontrados (0 = capítulos soltos). */
  volumeCount?: number
  onExport: (opts: {
    mode: EpubMode
    direction: EpubDirection
    format: ExportFormat
  }) => Promise<EpubResult>
  onClose: () => void
}

export function EpubExportModal({
  title,
  volumeCount,
  onExport,
  onClose,
}: EpubExportModalProps) {
  const mode: EpubMode = volumeCount === 0 ? 'chapter' : 'volume'
  const direction: EpubDirection = 'ltr'
  const storedFormat = useExportFormat()
  const [format, setFormat] = useState<ExportFormat>(storedFormat)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<EpubResult | null>(null)

  const label = formatLabel(format)

  async function handleGenerate() {
    setLoading(true)
    setError(null)
    setResult(null)
    try {
      const res = await onExport({ mode, direction, format })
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
      aria-label={`Exportar ${label} — ${title}`}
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
                Exportar {label}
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

        {/* Seletor de formato */}
        <div className="space-y-2">
          <p className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
            Formato de saída
          </p>
          <ExportFormatSelector value={format} onChange={setFormat} />
        </div>

        {/* Resumo fixo */}
        <div className="rounded-xl border border-neutral-800 bg-neutral-900/50 px-3.5 py-2.5 text-xs text-neutral-400">
          {mode === 'volume'
            ? `Gera 1 arquivo ${label} por volume (leitura esquerda → direita).`
            : `Gera 1 arquivo ${label} por capítulo (leitura esquerda → direita).`}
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
              {result.count === 1 ? 'arquivo gerado' : 'arquivos gerados'} com
              sucesso!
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
            {loading
              ? `Gerando ${label}…`
              : result
                ? 'Gerar novamente'
                : `Gerar ${label}`}
          </button>
        </div>
      </div>
    </div>
  )
}
