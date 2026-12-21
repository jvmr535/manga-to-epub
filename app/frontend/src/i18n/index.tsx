import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { en, type Messages } from './messages/en'
import { ptBR } from './messages/pt-br'

export type Locale = 'en' | 'pt-br'

export const DEFAULT_LOCALE: Locale = 'en'
const STORAGE_KEY = 'hp_locale'

const CATALOGS: Record<Locale, Messages> = {
  en,
  'pt-br': ptBR,
}

const HTML_LANG: Record<Locale, string> = {
  en: 'en',
  'pt-br': 'pt-BR',
}

export function formatMessage(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    key in vars ? String(vars[key]) : `{${key}}`,
  )
}

interface I18nContextValue {
  locale: Locale
  setLocale: (next: Locale) => void
  t: Messages
  fmt: (template: string, vars: Record<string, string | number>) => string
}

const I18nContext = createContext<I18nContextValue>({
  locale: DEFAULT_LOCALE,
  setLocale: () => {},
  t: en,
  fmt: formatMessage,
})

function loadStoredLocale(): Locale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === 'en' || raw === 'pt-br') return raw
  } catch {
    // ignore storage errors
  }
  return DEFAULT_LOCALE
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(DEFAULT_LOCALE)

  useEffect(() => {
    const initial = loadStoredLocale()
    setLocaleState(initial)
    document.documentElement.lang = HTML_LANG[initial]
  }, [])

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next)
    if (typeof window !== 'undefined') {
      document.documentElement.lang = HTML_LANG[next]
      try {
        window.localStorage.setItem(STORAGE_KEY, next)
      } catch {
        // ignore storage errors
      }
    }
  }, [])

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: CATALOGS[locale],
      fmt: formatMessage,
    }),
    [locale, setLocale],
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}
