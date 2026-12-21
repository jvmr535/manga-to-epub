/// <reference types="vite/client" />
import {
  HeadContent,
  Link,
  Scripts,
  createRootRoute,
} from '@tanstack/react-router'
import * as React from 'react'
import { HeaderDownloadBadge } from '~/components/ActiveDownloadIndicator'
import { DefaultCatchBoundary } from '~/components/DefaultCatchBoundary'
import { NotFound } from '~/components/NotFound'
import { BrandMark, LocaleToggle, ThemeToggle } from '~/components/ui'
import { I18nProvider, useI18n } from '~/i18n'
import appCss from '~/styles/app.css?url'
import { seo } from '~/utils/seo'

const THEME_INIT_SCRIPT = `(function(){try{var v=localStorage.getItem("color-scheme");if(v==="light"||v==="dark"){var m=document.querySelector('meta[name="color-scheme"]');if(m)m.setAttribute("content",v);}}catch(e){}})();`

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'color-scheme', content: 'light dark' },
      ...seo({
        title: 'Hanko Press',
        description:
          'Search manga, assemble volumes, and build clean EPUB 3 editions ready for reading.',
      }),
    ],
    links: [
      { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
      {
        rel: 'preconnect',
        href: 'https://fonts.gstatic.com',
        crossOrigin: 'anonymous',
      },
      {
        rel: 'stylesheet',
        href: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Shippori+Mincho:wght@500;600;700&display=swap',
      },
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
    ],
    scripts: [{ children: THEME_INIT_SCRIPT }],
  }),
  errorComponent: DefaultCatchBoundary,
  notFoundComponent: () => <NotFound />,
  shellComponent: RootDocument,
})

const navLinkClass =
  'relative flex items-center gap-1.5 py-1.5 text-sm font-medium text-ink-secondary transition-colors hover:text-ink'
const navLinkActiveClass =
  'text-ink font-semibold after:absolute after:inset-x-0 after:-bottom-[13px] after:h-[2px] after:bg-hanko'

function AppShell({ children }: { children: React.ReactNode }) {
  const { t } = useI18n()

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-line bg-paper/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-3">
          <Link to="/" className="transition-opacity hover:opacity-85">
            <BrandMark showSubtitle />
          </Link>

          <nav className="flex items-center gap-4 sm:gap-5" aria-label={t.nav.primaryLabel}>
            <Link
              to="/montagens"
              activeProps={{ className: navLinkActiveClass }}
              className={navLinkClass}
            >
              {t.nav.mounts}
            </Link>
            <Link
              to="/downloads"
              activeProps={{ className: navLinkActiveClass }}
              className={navLinkClass}
            >
              {t.nav.downloads}
            </Link>
            <HeaderDownloadBadge />
            <Link
              to="/pasta"
              activeProps={{ className: navLinkActiveClass }}
              className={navLinkClass}
            >
              {t.nav.library}
            </Link>
            <span className="h-4 w-px bg-line" aria-hidden="true" />
            <div className="flex items-center gap-2">
              <LocaleToggle />
              <ThemeToggle />
            </div>
          </nav>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-5 py-8">
        {children}
      </main>

      <footer className="flex flex-wrap items-center justify-center gap-2 border-t border-line py-5 text-xs text-ink-muted">
        <span className="font-serif font-semibold text-ink-secondary">
          {t.brand.name}
        </span>
        <span aria-hidden="true">·</span>
        <span>{t.footer.by}</span>
        <span aria-hidden="true">·</span>
        <span>
          {t.footer.sources}{' '}
          <a
            href="https://mangadex.org"
            target="_blank"
            rel="noreferrer"
            className="underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink"
          >
            MangaDex
          </a>{' '}
          {t.footer.and}{' '}
          <a
            href="https://comickz.co.uk"
            target="_blank"
            rel="noreferrer"
            className="underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink"
          >
            ComickZ
          </a>
        </span>
      </footer>
    </>
  )
}

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body className="flex min-h-screen flex-col bg-paper text-ink antialiased">
        <I18nProvider>
          <AppShell>{children}</AppShell>
        </I18nProvider>
        <Scripts />
      </body>
    </html>
  )
}
