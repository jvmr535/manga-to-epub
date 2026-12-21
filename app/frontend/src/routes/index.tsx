import { createFileRoute, Link } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUpRight, BookOpen, Check, KeyRound, Loader2, Search, X } from 'lucide-react'
import { api, type SearchLang, type SearchResult, type SearchSource } from '~/api/client'
import { useI18n } from '~/i18n'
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
  const { t, fmt } = useI18n()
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
      setTokenSavedMsg(st.comickzTokenConfigured ? t.search.tokenSaved : t.search.tokenRemoved)
      if (st.comickzTokenConfigured) setTokenOpen(false)
    } catch (err) {
      setTokenSavedMsg(err instanceof Error ? err.message : t.search.tokenSaveError)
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
        const rawRes = await api.search(activeSource, q, activeLang)
        const r = Array.isArray(rawRes) ? rawRes : []
        if (id !== reqId.current) return
        cache.current.set(key, r)
        setResults(r)
        setSearched(true)
      } catch (err) {
        if (id !== reqId.current) return
        console.error('Search error:', err)
        setError(t.search.searchNotFoundError)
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
    <div className="relative -mx-5 -my-8 flex flex-1 flex-col items-center px-5 py-12 sm:py-16">
      {/* Subtle manga screentone texture over paper */}
      <div
        className="screentone pointer-events-none absolute inset-0 overflow-hidden opacity-45"
        aria-hidden="true"
      />

      {/* Main area — centered when empty, rises smoothly once results appear */}
      <div
        className={`relative z-10 flex w-full max-w-5xl flex-col items-center transition-all duration-300 ${
          hasResults ? 'mt-0' : 'my-auto pb-12'
        }`}
      >
        {/* Editorial header */}
        <div className="flex flex-col items-center text-center">
          <p className="mb-3 text-[11px] font-medium tracking-[0.26em] text-hanko uppercase">
            {t.search.eyebrow}
          </p>

          <h1 className="font-serif text-balance text-5xl font-semibold leading-[1.05] tracking-tight text-ink sm:text-6xl">
            {t.search.title}
          </h1>

          <p className="mt-4 max-w-md text-balance text-[15px] leading-relaxed text-ink-secondary">
            {t.search.description}
          </p>
        </div>

        {/* Clean search bar on paper */}
        <div className="mt-9 w-full max-w-xl">
          <div className="group flex items-center rounded-lg border border-line-strong bg-surface shadow-sm transition-colors focus-within:border-hanko">
            <Search
              size={18}
              strokeWidth={1.6}
              className="pointer-events-none ml-4 shrink-0 text-ink-muted transition-colors group-focus-within:text-hanko"
              aria-hidden="true"
            />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.search.placeholder}
              aria-label={t.search.ariaLabel}
              className="w-full bg-transparent px-3.5 py-3.5 text-[15px] text-ink outline-none placeholder:text-ink-muted"
            />
            {loading && (
              <Loader2
                size={17}
                className="mr-4 shrink-0 animate-spin text-hanko"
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
                aria-label={t.search.clearAriaLabel}
                className="mr-1 rounded-md p-1.5 text-ink-muted transition-colors hover:bg-sunk hover:text-ink"
              >
                <X size={15} strokeWidth={1.6} />
              </button>
            )}
            <select
              value={source}
              onChange={(e) => changeSource(e.target.value as SearchSource)}
              aria-label={t.search.sourceAriaLabel}
              className="mr-1.5 shrink-0 cursor-pointer rounded-md border border-line bg-sunk px-2.5 py-1.5 text-xs font-medium text-ink outline-none transition-colors hover:border-line-strong focus:border-hanko"
            >
              <option value="mangadex">MangaDex</option>
              <option value="comickz">ComickZ</option>
            </select>
            <select
              value={lang}
              onChange={(e) => changeLang(e.target.value as SearchLang)}
              aria-label={t.search.langAriaLabel}
              className="mr-2.5 shrink-0 cursor-pointer rounded-md border border-line bg-sunk px-2.5 py-1.5 text-xs font-medium text-ink outline-none transition-colors hover:border-line-strong focus:border-hanko"
            >
              <option value="pt-br">PT-BR</option>
              <option value="en">EN</option>
            </select>
          </div>

          {/* Subtle note about the active catalog source */}
          <div className="mt-4 flex flex-col items-center gap-2">
            <p className="text-center text-xs leading-relaxed text-ink-muted">
              {t.search.currentCatalog}{' '}
              {source === 'comickz' ? (
                <a
                  href="https://comickz.co.uk"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-ink-secondary underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink"
                >
                  ComickZ
                </a>
              ) : (
                <a
                  href="https://mangadex.org"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-ink-secondary underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink"
                >
                  MangaDex
                </a>
              )}
              . {t.search.catalogNote}
            </p>

            {source === 'comickz' && (
              <div className="w-full max-w-md">
                <div className="flex items-center justify-center gap-2 text-xs">
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      tokenConfigured
                        ? 'border-emerald-700/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-amber-700/25 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                    }`}
                  >
                    {tokenConfigured ? (
                      <Check size={11} aria-hidden="true" />
                    ) : (
                      <KeyRound size={11} aria-hidden="true" />
                    )}
                    {tokenConfigured
                      ? t.search.tokenConfigured
                      : t.search.tokenRequired}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setTokenOpen((v) => !v)
                      setTokenSavedMsg(null)
                    }}
                    className="text-ink-secondary underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink"
                  >
                    {tokenOpen
                      ? t.search.tokenClose
                      : tokenConfigured
                        ? t.search.tokenUpdate
                        : t.search.tokenConfigure}
                  </button>
                </div>

                {tokenOpen && (
                  <div className="mt-2 flex items-center gap-2 rounded-md border border-line bg-surface p-2">
                    <input
                      type="password"
                      value={tokenDraft}
                      onChange={(e) => setTokenDraft(e.target.value)}
                      placeholder={t.search.tokenPlaceholder}
                      className="min-w-0 flex-1 bg-transparent px-2 py-1 text-xs text-ink outline-none placeholder:text-ink-muted"
                    />
                    <button
                      type="button"
                      disabled={tokenSaving}
                      onClick={() => void saveToken()}
                      className="shrink-0 rounded-md bg-hanko px-3 py-1.5 text-xs font-medium text-hanko-ink transition-colors hover:bg-hanko-hover disabled:opacity-50"
                    >
                      {tokenSaving ? t.search.tokenSaving : t.search.tokenSave}
                    </button>
                  </div>
                )}
                {tokenSavedMsg && (
                  <p className="mt-1 text-center text-xs text-ink-secondary">
                    {tokenSavedMsg}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Quick suggestions when search is empty */}
          {!query && (
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              {['BEASTARS', 'Vinland Saga', 'Vagabond', 'Berserk', 'Monster'].map(
                (name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setQuery(name)}
                    className="rounded-md border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-secondary transition-colors hover:border-line-strong hover:text-ink"
                  >
                    {name}
                  </button>
                ),
              )}
            </div>
          )}
        </div>

        {/* Results shelf (tankōbon style) */}
        {hasResults && (
          <div className="mt-12 w-full">
            {(error || (results.length === 0 && !loading)) ? (
              <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line-strong bg-surface/60 px-4 py-14 text-center">
                <BookOpen
                  size={24}
                  strokeWidth={1.5}
                  className="text-ink-muted"
                  aria-hidden="true"
                />
                <p className="font-serif text-lg font-medium text-ink">
                  {t.search.emptyTitle}
                </p>
                <p className="text-xs text-ink-secondary">
                  {fmt(t.search.emptyDescription, {
                    query: query.trim(),
                    source: source === 'comickz' ? 'ComickZ' : 'MangaDex',
                  })}
                </p>
                {source === 'mangadex' && (
                  <button
                    type="button"
                    onClick={() => changeSource('comickz')}
                    className="mt-1 inline-flex items-center gap-1.5 rounded-md border border-hanko bg-hanko-soft px-4 py-2 text-xs font-medium text-hanko transition-colors hover:bg-hanko hover:text-hanko-ink"
                  >
                    {fmt(t.search.tryComickzButton, { query: query.trim() })}
                    <ArrowUpRight size={14} strokeWidth={1.6} aria-hidden="true" />
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="mb-5 flex items-center justify-between border-b border-line pb-2.5">
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] font-medium tracking-[0.18em] text-ink-secondary uppercase">
                      {fmt(t.search.resultsHeading, {
                        source: source === 'comickz' ? 'ComickZ' : 'MangaDex',
                      })}
                    </span>
                    {source === 'mangadex' && (
                      <button
                        type="button"
                        onClick={() => changeSource('comickz')}
                        className="text-xs text-ink-muted underline decoration-line-strong underline-offset-2 transition-colors hover:text-hanko"
                      >
                        {t.search.tryComickzLink}
                      </button>
                    )}
                  </div>
                  <span className="text-xs tabular-nums text-ink-muted">
                    {results.length}{' '}
                    {results.length === 1
                      ? t.search.workSingular
                      : t.search.workPlural}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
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
  const { t, fmt } = useI18n()
  return (
    <Link
      to="/obra/$source/$slug"
      params={{ source: manga.source, slug: manga.slug }}
      className="group flex flex-col overflow-hidden rounded-[4px] border border-line bg-surface transition-all duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-md"
    >
      {/* Vertical tankōbon cover */}
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-sunk">
        {manga.thumbUrl ? (
          <img
            src={thumbSrc(manga.source, manga.thumbUrl)}
            alt={fmt(t.search.coverAlt, { title: manga.title })}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            onError={(e) => (e.currentTarget.style.display = 'none')}
          />
        ) : (
          <div className="flex h-full items-center justify-center">
            <BookOpen size={24} strokeWidth={1.4} className="text-ink-muted" aria-hidden="true" />
          </div>
        )}

        {/* Subtle spine shadow on the left */}
        <div
          className="pointer-events-none absolute inset-y-0 left-0 w-2 bg-gradient-to-r from-black/30 to-transparent"
          aria-hidden="true"
        />

        {/* Discreet status label */}
        {manga.status && (
          <span className="absolute right-2 top-2 rounded-[3px] bg-paper/92 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider text-ink uppercase shadow-sm backdrop-blur-xs">
            {manga.status}
          </span>
        )}
      </div>

      {/* Cover caption */}
      <div className="flex flex-1 flex-col justify-between gap-2 border-t border-line p-3">
        <p className="font-serif line-clamp-2 text-[13px] font-semibold leading-snug text-ink group-hover:text-hanko">
          {manga.title}
        </p>
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span className="truncate tabular-nums">
            {[manga.year ? String(manga.year) : '', manga.demographic || '']
              .filter(Boolean)
              .join(' · ') || t.search.mangaFallback}
          </span>
          <ArrowUpRight
            size={12}
            strokeWidth={1.6}
            className="shrink-0 text-ink-muted transition-colors group-hover:text-hanko"
            aria-hidden="true"
          />
        </div>
      </div>
    </Link>
  )
}
