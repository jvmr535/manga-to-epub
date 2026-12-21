import { createFileRoute, Link } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUpRight, BookOpen, Check, KeyRound, Loader2, Search, X } from 'lucide-react'
import { api, type SearchLang, type SearchResult, type SearchSource } from '~/api/client'
import { thumbSrc } from '~/utils/img'

export const Route = createFileRoute('/')({
  component: SearchPage,
})

const MIN_QUERY = 2
const DEBOUNCE_MS = 380

const LANG_STORAGE_KEY = 'mm_search_lang'
const SOURCE_STORAGE_KEY = 'mm_search_source'

function loadLang(): SearchLang {
  if (typeof window === 'undefined') return 'pt-br'
  const v = window.localStorage.getItem(LANG_STORAGE_KEY)
  return v === 'en' ? 'en' : 'pt-br'
}

function loadSource(): SearchSource {
  if (typeof window === 'undefined') return 'mangadex'
  const v = window.localStorage.getItem(SOURCE_STORAGE_KEY)
  return v === 'comickz' ? 'comickz' : 'mangadex'
}

function SearchPage() {
  const [query, setQuery] = useState('')
  const [lang, setLang] = useState<SearchLang>(loadLang)
  const [source, setSource] = useState<SearchSource>(loadSource)
  const [results, setResults] = useState<SearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [searched, setSearched] = useState(false)
  const [tokenConfigured, setTokenConfigured] = useState<boolean | null>(null)
  const [tokenOpen, setTokenOpen] = useState(false)
  const [tokenDraft, setTokenDraft] = useState('')
  const [tokenSaving, setTokenSaving] = useState(false)
  const [tokenSavedMsg, setTokenSavedMsg] = useState<string | null>(null)

  const cache = useRef(new Map<string, SearchResult[]>())
  const reqId = useRef(0)

  useEffect(() => {
    if (source !== 'comickz') return
    let alive = true
    api
      .getSettings()
      .then((st) => {
        if (alive) setTokenConfigured(Boolean(st.comickzTokenConfigured))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [source])

  const changeLang = (next: SearchLang) => {
    setLang(next)
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LANG_STORAGE_KEY, next)
    }
  }

  const changeSource = (next: SearchSource) => {
    setSource(next)
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SOURCE_STORAGE_KEY, next)
    }
  }

  const saveToken = async () => {
    setTokenSaving(true)
    setTokenSavedMsg(null)
    try {
      const st = await api.updateSettings({ comickzToken: tokenDraft.trim() })
      setTokenConfigured(Boolean(st.comickzTokenConfigured))
      setTokenDraft('')
      setTokenSavedMsg(st.comickzTokenConfigured ? 'Token salvo.' : 'Token removido.')
      if (st.comickzTokenConfigured) setTokenOpen(false)
    } catch (err) {
      setTokenSavedMsg(err instanceof Error ? err.message : 'Erro ao salvar token')
    } finally {
      setTokenSaving(false)
    }
  }

  const runSearch = useCallback(
    async (raw: string, activeSource: SearchSource, activeLang: SearchLang) => {
      const q = raw.trim()
      if (q.length < MIN_QUERY) {
        setResults([])
        setLoading(false)
        setSearched(false)
        return
      }
      const key = `${activeSource}:${activeLang}:${q.toLowerCase()}`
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
        const r = await api.search(activeSource, q, activeLang)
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
    },
    [],
  )

  useEffect(() => {
    const q = query.trim()
    if (q.length < MIN_QUERY) {
      setResults([])
      setError(null)
      setLoading(false)
      setSearched(false)
      return
    }
    const t = setTimeout(() => runSearch(q, source, lang), DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [query, source, lang, runSearch])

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
                className="mr-1 rounded-lg p-1.5 text-[#7c746c] transition hover:bg-white/10 hover:text-white"
              >
                <X size={16} />
              </button>
            )}
            <select
              value={source}
              onChange={(e) => changeSource(e.target.value as SearchSource)}
              aria-label="Fonte de busca"
              className="mr-1.5 shrink-0 cursor-pointer rounded-lg border border-white/15 bg-[#0b0a0d] px-2.5 py-1.5 text-xs font-bold text-[#f6f0e4] outline-none transition hover:border-[#e0483e]/60 focus:border-[#e0483e]"
            >
              <option value="mangadex">MangaDex</option>
              <option value="comickz">ComickZ</option>
            </select>
            <select
              value={lang}
              onChange={(e) => changeLang(e.target.value as SearchLang)}
              aria-label="Idioma da busca"
              className="mr-2.5 shrink-0 cursor-pointer rounded-lg border border-white/15 bg-[#0b0a0d] px-2.5 py-1.5 text-xs font-bold text-[#f6f0e4] outline-none transition hover:border-[#e0483e]/60 focus:border-[#e0483e]"
            >
              <option value="pt-br">PT-BR</option>
              <option value="en">EN</option>
            </select>
          </div>

          {/* Aviso discreto sobre a fonte do catálogo */}
          <div className="mt-4 flex flex-col items-center gap-2">
            <p className="text-center text-[11px] leading-relaxed text-[#7c746c]">
              Catálogo atual:{' '}
              {source === 'comickz' ? (
                <a
                  href="https://comickz.co.uk"
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-[#a8a096] underline underline-offset-2 transition hover:text-[#f6f0e4]"
                >
                  ComickZ
                </a>
              ) : (
                <a
                  href="https://mangadex.org"
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-[#a8a096] underline underline-offset-2 transition hover:text-[#f6f0e4]"
                >
                  MangaDex
                </a>
              )}
              . Obras sem capítulos disponíveis na fonte (PT-BR ou EN) não
              aparecem para download.
            </p>

            {source === 'comickz' && (
              <div className="w-full max-w-md">
                <div className="flex items-center justify-center gap-2 text-[11px]">
                  <span
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono ${
                      tokenConfigured
                        ? 'bg-emerald-950/50 text-emerald-300'
                        : 'bg-amber-950/50 text-amber-300'
                    }`}
                  >
                    {tokenConfigured ? (
                      <Check size={11} aria-hidden="true" />
                    ) : (
                      <KeyRound size={11} aria-hidden="true" />
                    )}
                    {tokenConfigured
                      ? 'Token ComickZ configurado'
                      : 'Token necessário para baixar no ComickZ'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setTokenOpen((v) => !v)
                      setTokenSavedMsg(null)
                    }}
                    className="text-[#a8a096] underline underline-offset-2 transition hover:text-[#f6f0e4]"
                  >
                    {tokenOpen ? 'Fechar' : tokenConfigured ? 'Atualizar token' : 'Configurar token'}
                  </button>
                </div>

                {tokenOpen && (
                  <div className="mt-2 flex items-center gap-2 rounded-lg border border-white/15 bg-[#15131a] p-2">
                    <input
                      type="password"
                      value={tokenDraft}
                      onChange={(e) => setTokenDraft(e.target.value)}
                      placeholder="Cole seu token JWT do ComickZ…"
                      className="min-w-0 flex-1 bg-transparent px-2 py-1 text-xs text-[#f6f0e4] outline-none placeholder:text-[#6e665f]"
                    />
                    <button
                      type="button"
                      disabled={tokenSaving}
                      onClick={() => void saveToken()}
                      className="shrink-0 rounded-md bg-[#e0483e] px-2.5 py-1 text-xs font-bold text-white transition hover:bg-[#c93c33] disabled:opacity-50"
                    >
                      {tokenSaving ? 'Salvando…' : 'Salvar'}
                    </button>
                  </div>
                )}
                {tokenSavedMsg && (
                  <p className="mt-1 text-center text-[11px] text-[#a8a096]">
                    {tokenSavedMsg}
                  </p>
                )}
              </div>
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
              <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-4 py-14 text-center">
                <BookOpen
                  size={26}
                  className="text-[#7c746c]"
                  aria-hidden="true"
                />
                <p className="text-sm text-[#9c938a]">
                  Nenhum mangá encontrado para “{query.trim()}” no{' '}
                  <span className="font-semibold text-[#f6f0e4]">
                    {source === 'comickz' ? 'ComickZ' : 'MangaDex'}
                  </span>
                  .
                </p>
                {source === 'mangadex' && (
                  <button
                    type="button"
                    onClick={() => changeSource('comickz')}
                    className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-[#e0483e]/60 bg-[#e0483e]/15 px-4 py-2 text-xs font-bold text-[#ffb0aa] transition hover:bg-[#e0483e] hover:text-white"
                  >
                    Buscar “{query.trim()}” no ComickZ
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="mb-4 flex items-center justify-between border-b border-white/10 pb-2">
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-bold tracking-[0.16em] text-[#9c938a] uppercase">
                      Resultados · {source === 'comickz' ? 'ComickZ' : 'MangaDex'}
                    </span>
                    {source === 'mangadex' && (
                      <button
                        type="button"
                        onClick={() => changeSource('comickz')}
                        className="text-[11px] text-[#8f877f] underline underline-offset-2 transition hover:text-[#e0483e]"
                      >
                        Não achou? Tentar no ComickZ
                      </button>
                    )}
                  </div>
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
            src={thumbSrc(manga.source, manga.thumbUrl)}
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
