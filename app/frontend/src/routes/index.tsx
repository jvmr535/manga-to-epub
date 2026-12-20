import { createFileRoute, Link } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUpRight, BookOpen, Loader2, Search, X } from 'lucide-react'
import { api, type SearchResult } from '~/api/client'

export const Route = createFileRoute('/')({
  component: SearchPage,
})

const MIN_QUERY = 2
const DEBOUNCE_MS = 380

function SearchPage() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [searched, setSearched] = useState(false)

  const cache = useRef(new Map<string, SearchResult[]>())
  const reqId = useRef(0)

  const runSearch = useCallback(async (raw: string) => {
    const q = raw.trim()
    if (q.length < MIN_QUERY) {
      setResults([])
      setLoading(false)
      setSearched(false)
      return
    }
    const key = q.toLowerCase()
    const cached = cache.current.get(key)
    if (cached) {
      setResults(cached)
      setLoading(false)
      setError(null)
      setSearched(true)
      return
    }
    const id = ++reqId.current
    setLoading(true)
    setError(null)
    try {
      const r = await api.search('mangadex', q)
      if (id !== reqId.current) return
      cache.current.set(key, r)
      setResults(r)
      setSearched(true)
    } catch (err) {
      if (id !== reqId.current) return
      setError(err instanceof Error ? err.message : String(err))
      setResults([])
      setSearched(true)
    } finally {
      if (id === reqId.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const q = query.trim()
    if (q.length < MIN_QUERY) {
      setResults([])
      setError(null)
      setLoading(false)
      setSearched(false)
      return
    }
    const t = setTimeout(() => runSearch(q), DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [query, runSearch])

  const hasResults = searched && query.trim().length >= MIN_QUERY

  return (
    <div className="relative -mx-5 -my-7 flex flex-1 flex-col items-center px-5 py-10 sm:py-14">
      {/* Composição de página de mangá (quadros + retícula halftone) */}
      <div
        className="pointer-events-none absolute inset-0 overflow-hidden"
        aria-hidden="true"
      >
        {/* Retícula de meio-tom (screentone) */}
        <div
          className="absolute inset-0 opacity-[0.14]"
          style={{
            backgroundImage:
              'radial-gradient(rgba(246,240,228,0.65) 1.05px, transparent 1.05px)',
            backgroundSize: '16px 16px',
            maskImage:
              'radial-gradient(ellipse 70% 60% at 50% 30%, black 15%, transparent 82%)',
          }}
        />
        {/* Moldura sutil de quadros (koma) no fundo */}
        <div className="mx-auto grid h-full max-w-6xl grid-cols-12 gap-3 p-4 opacity-[0.045]">
          <div className="col-span-4 rounded-sm border-2 border-[#f6f0e4]" />
          <div className="col-span-8 grid grid-rows-3 gap-3">
            <div className="row-span-2 rounded-sm border-2 border-[#f6f0e4]" />
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-sm border-2 border-[#f6f0e4]" />
              <div className="rounded-sm border-2 border-[#e0483e]" />
            </div>
          </div>
        </div>
        {/* Brilho quente sutil */}
        <div className="absolute left-1/2 top-24 h-72 w-[38rem] -translate-x-1/2 rounded-full bg-[#e0483e]/10 blur-3xl" />
      </div>

      {/* Área principal — centralizada quando vazia, sobe suavemente ao mostrar capas */}
      <div
        className={`relative z-10 flex w-full max-w-4xl flex-col items-center transition-all duration-300 ${
          hasResults ? 'mt-0' : 'my-auto pb-12'
        }`}
      >
        {/* Cabeçalho de capa de mangá */}
        <div className="flex flex-col items-center text-center">
          <div className="mb-4 flex items-center gap-2.5">
            <span className="h-px w-8 bg-[#e0483e]/60" />
            <span className="text-[11px] font-bold tracking-[0.28em] text-[#e0483e] uppercase">
              第 01 巻 · Coleção EPUB
            </span>
            <span className="h-px w-8 bg-[#e0483e]/60" />
          </div>

          <h1 className="text-balance text-5xl font-black leading-[0.98] tracking-[-0.045em] text-[#f6f0e4] sm:text-7xl">
            Mangá{' '}
            <span className="inline-block -rotate-3 rounded-md bg-[#e0483e] px-2.5 py-0.5 text-[0.65em] font-black italic tracking-tight text-[#fff9f0] shadow-[4px_4px_0px_rgba(246,240,228,0.2)]">
              to
            </span>{' '}
            EPUB
          </h1>

          <p className="mt-5 max-w-md text-balance text-[15px] leading-relaxed text-[#a8a096]">
            Descubra histórias, monte seus volumes e leve sua coleção para
            qualquer leitor digital.
          </p>
        </div>

        {/* Barra de busca estilo quadro principal com sombra sólida de HQ */}
        <div className="mt-8 w-full max-w-xl">
          <div className="group flex items-center rounded-xl border-2 border-[#f6f0e4]/25 bg-[#15131a] shadow-[6px_6px_0px_rgba(224,72,62,0.25)] transition focus-within:border-[#f6f0e4] focus-within:shadow-[6px_6px_0px_#e0483e]">
            <Search
              size={19}
              className="pointer-events-none ml-4 shrink-0 text-[#8f877f] transition group-focus-within:text-[#e0483e]"
              aria-hidden="true"
            />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Procure por um mangá ou série…"
              aria-label="Buscar mangá"
              className="w-full bg-transparent px-3.5 py-4 text-[15px] font-medium text-[#f6f0e4] outline-none placeholder:text-[#7c746c]"
            />
            {loading && (
              <Loader2
                size={18}
                className="mr-4 shrink-0 animate-spin text-[#e0483e]"
                aria-hidden="true"
              />
            )}
            {!loading && query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  setResults([])
                  setSearched(false)
                }}
                aria-label="Limpar busca"
                className="mr-3 rounded-lg p-1.5 text-[#7c746c] transition hover:bg-white/10 hover:text-white"
              >
                <X size={16} />
              </button>
            )}
          </div>

          {/* Sugestões rápidas quando a busca está vazia */}
          {!query && (
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              {['BEASTARS', 'Vinland Saga', 'Vagabond', 'Berserk', 'Monster'].map(
                (name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setQuery(name)}
                    className="rounded-md border border-white/12 bg-white/[0.03] px-3 py-1.5 text-xs font-semibold text-[#c9c0b5] transition hover:-translate-y-0.5 hover:border-[#e0483e] hover:bg-[#e0483e]/12 hover:text-white"
                  >
                    {name}
                  </button>
                ),
              )}
            </div>
          )}
        </div>

        {/* Grade de resultados estilo prateleira de volumes (tankōbon) */}
        {hasResults && (
          <div className="mt-10 w-full">
            {error ? (
              <div className="mx-auto max-w-md rounded-xl border-2 border-[#e0483e]/50 bg-[#e0483e]/10 px-4 py-3 text-center text-sm text-[#ffb0aa]">
                {error}
              </div>
            ) : results.length === 0 && !loading ? (
              <div className="rounded-xl border border-dashed border-white/15 py-14 text-center">
                <BookOpen
                  size={26}
                  className="mx-auto mb-2.5 text-[#7c746c]"
                  aria-hidden="true"
                />
                <p className="text-sm text-[#9c938a]">
                  Nenhum mangá encontrado para “{query.trim()}”.
                </p>
              </div>
            ) : (
              <>
                <div className="mb-4 flex items-center justify-between border-b border-white/10 pb-2">
                  <span className="text-xs font-bold tracking-[0.16em] text-[#9c938a] uppercase">
                    Resultados
                  </span>
                  <span className="rounded bg-white/[0.06] px-2 py-0.5 font-mono text-[11px] text-[#c9c0b5]">
                    {results.length} {results.length === 1 ? 'obra' : 'obras'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {results.map((m) => (
                    <MangaPanelCard
                      key={`${m.source}-${m.slug}`}
                      manga={m}
                    />
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function MangaPanelCard({ manga }: { manga: SearchResult }) {
  return (
    <Link
      to="/obra/$source/$slug"
      params={{ source: manga.source, slug: manga.slug }}
      className="group relative flex flex-col overflow-hidden rounded-lg border-2 border-white/15 bg-[#15131a] shadow-[4px_4px_0px_rgba(0,0,0,0.5)] transition-all duration-200 hover:-translate-x-0.5 hover:-translate-y-1 hover:border-[#f6f0e4] hover:shadow-[6px_6px_0px_#e0483e]"
    >
      {/* Capa vertical estilo volume físico */}
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#1e1b24]">
        {manga.thumbUrl ? (
          <img
            src={manga.thumbUrl}
            alt={`Capa de ${manga.title}`}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
            onError={(e) => (e.currentTarget.style.display = 'none')}
          />
        ) : (
          <div className="flex h-full items-center justify-center">
            <BookOpen size={24} className="text-[#6e665f]" aria-hidden="true" />
          </div>
        )}

        {/* Lombada sutil à esquerda */}
        <div
          className="pointer-events-none absolute inset-y-0 left-0 w-2 bg-gradient-to-r from-black/55 to-transparent"
          aria-hidden="true"
        />

        {/* Selo de status no canto */}
        {manga.status && (
          <span className="absolute right-2 top-2 rounded bg-[#0b0a0d]/85 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-[#f6f0e4] uppercase backdrop-blur-sm">
            {manga.status}
          </span>
        )}

        {/* Sombra inferior para legibilidade */}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-[#15131a] to-transparent"
          aria-hidden="true"
        />
      </div>

      {/* Rodapé da capa */}
      <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
        <p className="line-clamp-2 text-xs font-bold leading-snug text-[#f6f0e4] group-hover:text-white">
          {manga.title}
        </p>
        <div className="flex items-center justify-between text-[10px] font-medium text-[#8d857c]">
          <span className="truncate">
            {[manga.year ? String(manga.year) : '', manga.demographic || '']
              .filter(Boolean)
              .join(' · ') || 'Mangá'}
          </span>
          <ArrowUpRight
            size={12}
            className="shrink-0 text-[#6e665f] transition group-hover:text-[#e0483e]"
            aria-hidden="true"
          />
        </div>
      </div>
    </Link>
  )
}
