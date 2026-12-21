import { Moon, Sun } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useI18n } from '~/i18n'

type Scheme = 'light' | 'dark'

const STORAGE_KEY = 'color-scheme'

function systemScheme(): Scheme {
  if (typeof window === 'undefined') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function getEffectiveScheme(): Scheme {
  if (typeof window === 'undefined') return 'light'
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (stored === 'light' || stored === 'dark') return stored
  } catch {
    // ignore storage errors
  }
  return systemScheme()
}

function applyMeta(value: Scheme | 'light dark') {
  const meta = document.querySelector('meta[name="color-scheme"]')
  if (meta) meta.setAttribute('content', value)
}

/**
 * Two-state theme toggle following Modern Web Guidance:
 * - Persists explicit overrides ("light" / "dark") in localStorage.
 * - Removes the override (returns to "light dark") when the target matches the OS.
 */
export function ThemeToggle() {
  const { t } = useI18n()
  const [effective, setEffective] = useState<Scheme>('light')

  useEffect(() => {
    setEffective(getEffectiveScheme())

    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onSystemChange = () => setEffective(getEffectiveScheme())
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return
      const next = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'light dark'
      applyMeta(next)
      setEffective(getEffectiveScheme())
    }

    mq.addEventListener('change', onSystemChange)
    window.addEventListener('storage', onStorage)
    return () => {
      mq.removeEventListener('change', onSystemChange)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  function toggle() {
    const target: Scheme = effective === 'dark' ? 'light' : 'dark'
    const sys = systemScheme()
    try {
      if (target === sys) {
        window.localStorage.removeItem(STORAGE_KEY)
        applyMeta('light dark')
      } else {
        window.localStorage.setItem(STORAGE_KEY, target)
        applyMeta(target)
      }
    } catch {
      applyMeta(target)
    }
    setEffective(target)
  }

  const label = effective === 'dark' ? t.theme.switchToLight : t.theme.switchToDark

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className="flex h-8 w-8 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-sunk hover:text-ink"
    >
      {effective === 'dark' ? (
        <Sun size={16} strokeWidth={1.5} aria-hidden="true" />
      ) : (
        <Moon size={16} strokeWidth={1.5} aria-hidden="true" />
      )}
    </button>
  )
}
