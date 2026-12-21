/// <reference types="vite/client" />
import {
  HeadContent,
  Link,
  Scripts,
  createRootRoute,
} from '@tanstack/react-router'
import * as React from 'react'
import { Download, Layers, Library } from 'lucide-react'
import { HeaderDownloadBadge } from '~/components/ActiveDownloadIndicator'
import { DefaultCatchBoundary } from '~/components/DefaultCatchBoundary'
import { NotFound } from '~/components/NotFound'
import appCss from '~/styles/app.css?url'
import { seo } from '~/utils/seo'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      ...seo({
        title: 'Mangá to EPUB',
        description:
          'Organize e transforme seus mangás em arquivos EPUB prontos para leitura.',
      }),
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
    ],
  }),
  errorComponent: DefaultCatchBoundary,
  notFoundComponent: () => <NotFound />,
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className="dark">
      <head>
        <HeadContent />
      </head>
      <body className="flex min-h-screen flex-col bg-[#0b0a0d] text-[#f6f0e4] antialiased selection:bg-[#e0483e]/35 selection:text-white">
        {/* Faixa sutil lateral vertical inspirada em lombadas de mangá */}
        <div
          className="pointer-events-none fixed left-3 top-1/2 hidden -translate-y-1/2 select-none flex-col items-center gap-3 text-[11px] font-bold tracking-[0.4em] text-white/[0.06] xl:flex"
          style={{ writingMode: 'vertical-rl' }}
          aria-hidden="true"
        >
          <span>漫画から電子書籍へ</span>
          <span className="h-8 w-px bg-white/[0.07]" />
          <span>VOL.</span>
        </div>

        <header className="sticky top-0 z-30 border-b-2 border-white/[0.08] bg-[#0b0a0d]/90 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-3">
            {/* Marca com carimbo hanko + tipografia de capa de mangá */}
            <Link
              to="/"
              className="group flex items-center gap-3 text-[#f6f0e4] transition"
            >
              <span className="relative flex h-9 w-9 items-center justify-center rounded-md border-2 border-[#f6f0e4]/85 bg-[#e0483e] text-sm font-black text-[#fff9f0] shadow-[3px_3px_0px_rgba(246,240,228,0.22)] transition-transform group-hover:-translate-x-0.5 group-hover:-translate-y-0.5">
                巻
              </span>
              <span className="flex flex-col leading-none">
                <span className="text-[16px] font-black tracking-[-0.02em]">
                  Mangá <span className="font-light italic text-[#e0483e]">to</span> EPUB
                </span>
                <span className="mt-1 text-[9px] font-bold tracking-[0.26em] text-[#8d857c] uppercase">
                  Estante Digital
                </span>
              </span>
            </Link>

            {/* Navegação estilo quadros/abas */}
            <nav className="flex items-center gap-1.5" aria-label="Principal">
              <Link
                to="/montagens"
                activeProps={{
                  className:
                    'bg-[#f6f0e4] text-[#111014] border-[#f6f0e4] font-bold shadow-[2px_2px_0px_#e0483e]',
                }}
                className="flex items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.03] px-3.5 py-1.5 text-xs font-medium text-[#c9c0b5] transition hover:border-white/25 hover:bg-white/[0.08] hover:text-white"
              >
                <Layers size={13} aria-hidden="true" />
                <span className="hidden sm:inline">Montagens</span>
              </Link>
              <Link
                to="/downloads"
                activeProps={{
                  className:
                    'bg-[#f6f0e4] text-[#111014] border-[#f6f0e4] font-bold shadow-[2px_2px_0px_#e0483e]',
                }}
                className="flex items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.03] px-3.5 py-1.5 text-xs font-medium text-[#c9c0b5] transition hover:border-white/25 hover:bg-white/[0.08] hover:text-white"
              >
                <Download size={13} aria-hidden="true" />
                <span className="hidden sm:inline">Downloads</span>
              </Link>
              <HeaderDownloadBadge />
              <Link
                to="/pasta"
                activeProps={{
                  className:
                    'bg-[#f6f0e4] text-[#111014] border-[#f6f0e4] font-bold shadow-[2px_2px_0px_#e0483e]',
                }}
                className="flex items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.03] px-3.5 py-1.5 text-xs font-medium text-[#c9c0b5] transition hover:border-white/25 hover:bg-white/[0.08] hover:text-white"
              >
                <Library size={13} aria-hidden="true" />
                <span className="hidden sm:inline">Biblioteca</span>
              </Link>
            </nav>
          </div>
        </header>

        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-5 py-7">
          {children}
        </main>

        <footer className="flex flex-wrap items-center justify-center gap-2 border-t border-white/[0.07] py-4 text-xs text-[#7c746c]">
          <span className="font-bold text-[#a9a095]">Mangá to EPUB</span>
          <span aria-hidden="true">·</span>
          <span>por João Rosa</span>
          <span aria-hidden="true">·</span>
          <span>
            catálogo via{' '}
            <a
              href="https://mangadex.org"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2 transition hover:text-[#f6f0e4]"
            >
              MangaDex
            </a>
          </span>
        </footer>
        <Scripts />
      </body>
    </html>
  )
}
