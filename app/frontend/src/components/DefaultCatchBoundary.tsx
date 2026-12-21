import { Link, useLocation, useRouter } from '@tanstack/react-router'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { RotateCcw } from 'lucide-react'

export function DefaultCatchBoundary({ error }: ErrorComponentProps) {
  const router = useRouter()
  const isRoot = useLocation({
    select: (location) => location.pathname === '/',
  })

  console.error('DefaultCatchBoundary Error:', error)

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 px-4 py-16 text-center">
      <div className="space-y-2">
        <span className="inline-block rounded-md border border-[#e0483e]/40 bg-[#e0483e]/12 px-2.5 py-0.5 text-[11px] font-bold tracking-[0.2em] text-[#e0483e] uppercase">
          Ops
        </span>
        <h2 className="text-2xl font-black tracking-tight text-[#f6f0e4]">
          Algo deu errado por aqui
        </h2>
        <p className="mx-auto max-w-sm text-sm text-[#9c938a]">
          Não foi possível carregar esta página agora. Tente novamente ou volte
          para o início.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={() => {
            void router.invalidate()
          }}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#e0483e] px-4 py-2 text-xs font-bold text-white transition hover:bg-[#c93c33]"
        >
          <RotateCcw size={13} aria-hidden="true" />
          Tentar novamente
        </button>
        {isRoot ? (
          <Link
            to="/"
            className="rounded-lg border border-white/15 bg-white/[0.04] px-4 py-2 text-xs font-semibold text-[#c9c0b5] transition hover:border-white/30 hover:text-white"
          >
            Início
          </Link>
        ) : (
          <Link
            to="/"
            className="rounded-lg border border-white/15 bg-white/[0.04] px-4 py-2 text-xs font-semibold text-[#c9c0b5] transition hover:border-white/30 hover:text-white"
            onClick={(e) => {
              e.preventDefault()
              window.history.back()
            }}
          >
            Voltar
          </Link>
        )}
      </div>
    </div>
  )
}
