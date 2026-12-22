import { createFileRoute, Link } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  Eye,
  FileWarning,
  FolderOpen,
  FolderSearch,
  HardDrive,
  Layers,
  Loader2,
  Pause,
  PauseCircle,
  Play,
  RotateCcw,
  RotateCw,
  Search,
  ShieldCheck,
  Trash2,
  Turtle,
  Wrench,
  X,
  XCircle,
  Zap,
} from 'lucide-react'
import {
  api,
  type BuildProgress,
  type ChapterTask,
  type DownloadRequest,
  type EpubDirection,
  type EpubMode,
  type ExportFormat,
  type JobStatus,
  type JobSummary,
  type MangaTree,
  type TreeEditorApi,
  type VolumeInput,
} from '~/api/client'
import { useDownloadEvents } from '~/api/events'
import {
  ActiveDownloadBanner,
  type LiveError,
} from '~/components/ActiveDownloadIndicator'
import { BuildQueuePanel } from '~/components/BuildQueuePanel'
import { ConfirmDialog } from '~/components/ConfirmDialog'
import { EpubExportModal } from '~/components/EpubExportModal'
import {
  ExportFormatSelector,
  FormatBadges,
} from '~/components/ExportFormatSelector'
import { PageGallery } from '~/components/PageGallery'
import { SortMenu } from '~/components/SortMenu'
import { Dropdown } from '~/components/Dropdown'
import { VolumeEditor } from '~/components/VolumeEditor'
import { useAsync } from '~/hooks/useAsync'
import { useIncremental } from '~/hooks/useIncremental'
import {
  setExportFormat,
  useExportFormat,
} from '~/lib/exportFormatStore'
import {
  takePendingDownload,
  type PendingDownload,
} from '~/lib/pendingDownload'
import {
  loadVolumeFormat,
  setVolumeFormat,
  useVolumeFormat,
} from '~/lib/volumeFormatStore'
import {
  DIGITS_OPTIONS,
  formatVolumeName,
  PREFIX_OPTIONS,
  reformatVolumeName,
  volumeNameExample,
  volumeNumber,
  type VolumeNameFormat,
} from '~/lib/volumeName'

/** Opções de retry: sem nada = tudo que falta; volume/capítulo restringe.
 *  force = re-baixa mesmo já concluído (arquivos sumiram da pasta). */
type RetryOpts = { volume?: string; chapterId?: string; force?: boolean }

// Progresso live de páginas: jobId → chapterNumber → {page, totalPages}
type ChapterProgress = { page: number; totalPages: number }
type LiveProgress = Record<string, Record<string, ChapterProgress>>
type FilterMode = 'all' | 'active' | 'done'

// Estado de download de um volume pendente, derivado do job e das tasks reais:
// idle = ainda não baixado · queued = na fila · downloading = baixando agora ·
// paused = pausado · done = concluído · failed = falhou/cancelado (dá para tentar de novo).
type VolumeDlStatus =
  | 'idle'
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'done'
  | 'failed'

// Número do volume → URL da capa real no disco (1ª página do 1º capítulo). Lê a
// árvore da pasta central de um job do mangá; como a árvore traz TODOS os volumes
// do mangá, um job só já cobre a coleção inteira já baixada (de qualquer sessão).
function diskCoversFromTree(
  tree: MangaTree | null,
  jobId: string,
  // Versão para furar o cache do <img>: quando muda (ex.: após trocar a capa ou
  // baixar), a URL muda e o navegador rebusca — sem precisar de F5.
  rev?: number,
): Record<number, string> {
  const m: Record<number, string> = {}
  if (!tree || !jobId) return m
  for (const vol of tree.volumes) {
    const num = volumeNumber(vol.name) ?? volumeNumber(vol.folder)
    if (num == null) continue
    const chap = vol.chapters.find((c) => c.firstPage)
    if (!chap) continue
    m[num] = api.mangaPageUrl(
      jobId,
      vol.folder,
      chap.folder,
      chap.firstPage,
      rev,
    )
  }
  return m
}
type VolumeFilter = 'all' | 'idle' | 'downloading' | 'done'

export const Route = createFileRoute('/downloads')({
  component: DownloadsPage,
})

function DownloadsPage() {
  const [listTick, setListTick] = useState(0)
  const [progressMap, setProgressMap] = useState<LiveProgress>({})
  // Capítulo atual sendo baixado por job (para exibir no card mesmo fechado).
  const [currentChapters, setCurrentChapters] = useState<Record<string, string>>(
    {},
  )
  // Progresso live de montagem de volume (EPUB/PDF) após os capítulos terminarem.
  const [buildMap, setBuildMap] = useState<Record<string, BuildProgress>>({})
  // Aviso rápido quando a geração automática de EPUB termina.
  const [epubToast, setEpubToast] = useState<{
    jobId: string
    message: string
  } | null>(null)
  // Erros recentes recebidos via SSE (capítulos falhos, EPUB, etc.).
  const [liveErrors, setLiveErrors] = useState<LiveError[]>([])
  const [filter, setFilter] = useState<FilterMode>('all')
  // Popup de confirmação da própria interface (substitui window.confirm).
  const [confirmState, setConfirmState] = useState<{
    title: string
    message: React.ReactNode
    confirmLabel: string
    onConfirm: () => void
  } | null>(null)

  // Seleção de volumes vinda da obra, aguardando o usuário escolher o que baixar.
  const [pending, setPending] = useState<PendingDownload | null>(null)
  const [staging, setStaging] = useState(false)
  // Nome do volume → jobId criado para baixá-lo. É daqui que sai o status de cada
  // capa (baixando/baixado): cruzamos o jobId com a lista de jobs. Some junto com
  // a seleção pendente (ambos vivem só nesta sessão da tela).
  const [volumeJobs, setVolumeJobs] = useState<Record<string, string>>({})
  // Formato do nome dos volumes — mesmo store da aba de montagem (persistido no
  // SQLite). Mexer aqui reflete lá e vice-versa; prevalece a última escolha.
  const nameFormat = useVolumeFormat()
  // Formato de exportação compartilhado ('epub' | 'pdf' | 'both').
  const exportFormat = useExportFormat()
  // Preferência de geração automática de EPUB para downloads de volumes pendentes.
  // Estado de carregamento ao enviar para download

  // Consome a seleção pendente uma vez, ao montar a tela, já reaplicando o formato
  // persistido aos nomes dos volumes (mantém a paridade com a aba de montagem).
  useEffect(() => {
    const p = takePendingDownload()
    if (!p || p.volumes.length === 0) return
    if (p.exportFormat) {
      setExportFormat(p.exportFormat)
    }
    void loadVolumeFormat().then((fmt) => {
      setPending({
        ...p,
        volumes: p.volumes.map((v) => ({
          ...v,
          name: reformatVolumeName(v.name, fmt),
        })),
      })
    })
  }, [])

  // Troca o formato (persiste no SQLite e reflete na aba de montagem) e reaplica
  // aos volumes pendentes, preservando o número intrínseco de cada um.
  function changeFormat(fmt: VolumeNameFormat) {
    setVolumeFormat(fmt)
    setPending((prev) =>
      prev
        ? {
            ...prev,
            volumes: prev.volumes.map((v) => ({
              ...v,
              name: reformatVolumeName(v.name, fmt),
            })),
          }
        : prev,
    )
  }

  const { data, error, rawError } = useAsync(() => api.listJobs(), [listTick])

  useDownloadEvents((e) => {
    if (e.type === 'chapter_start' && e.chapterNumber !== undefined) {
      const chapterNumber = e.chapterNumber
      setCurrentChapters((prev) => ({ ...prev, [e.jobId]: chapterNumber }))
      setListTick((t) => t + 1)
    } else if (e.type === 'progress' && e.chapterNumber !== undefined) {
      const chapterNumber = e.chapterNumber
      setCurrentChapters((prev) => ({ ...prev, [e.jobId]: chapterNumber }))
      setProgressMap((prev) => ({
        ...prev,
        [e.jobId]: {
          ...prev[e.jobId],
          [chapterNumber]: {
            page: e.page ?? 0,
            totalPages: e.totalPages ?? 0,
          },
        },
      }))
    } else if (e.type === 'build_progress') {
      setBuildMap((prev) => ({
        ...prev,
        [e.jobId]: {
          phase: e.phase || 'epub',
          label: e.message || 'Montando volume…',
          current: e.page ?? 0,
          total: e.totalPages ?? 0,
          percent: e.percent ?? 0,
        },
      }))
    } else if (e.type === 'epub_done') {
      setBuildMap((prev) => {
        const next = { ...prev }
        delete next[e.jobId]
        return next
      })
      setEpubToast({
        jobId: e.jobId,
        message: e.message || 'EPUB gerado com sucesso!',
      })
      setListTick((t) => t + 1)
    } else if (e.type === 'error') {
      const msg = e.message || 'Erro desconhecido durante o download'
      setLiveErrors((prev) => {
        const entry: LiveError = {
          id: `${e.jobId}-${e.chapterNumber ?? 'all'}-${Date.now()}`,
          jobId: e.jobId,
          chapterNumber: e.chapterNumber,
          message: msg,
          at: Date.now(),
        }
        return [entry, ...prev].slice(0, 5)
      })
      setListTick((t) => t + 1)
    } else {
      if (e.type === 'job_done') {
        setCurrentChapters((prev) => {
          const next = { ...prev }
          delete next[e.jobId]
          return next
        })
        setBuildMap((prev) => {
          const next = { ...prev }
          delete next[e.jobId]
          return next
        })
      }
      setListTick((t) => t + 1)
    }
  })

  const list = data ?? []

  // Job já existente do mangá pendente (qualquer sessão): usado para ler a pasta
  // central e saber quais volumes já estão no disco, com a capa real. Preferimos
  // um job com capítulos concluídos; a árvore dele traz a coleção inteira.
  const pendingJob = useMemo(() => {
    if (!pending) return null
    const same = list.filter(
      (j) =>
        j.source === pending.source &&
        (j.slug ? j.slug === pending.slug : j.title === pending.title),
    )
    return same.find((j) => j.completedChapters > 0) ?? same[0] ?? null
  }, [pending, list])

  const { data: pendingTree } = useAsync(
    () =>
      pendingJob ? api.getMangaTree(pendingJob.jobId) : Promise.resolve(null),
    [pendingJob?.jobId, listTick],
  )

  // Número do volume → capa real no disco (baixados de qualquer sessão).
  const diskCovers = useMemo(
    () => diskCoversFromTree(pendingTree, pendingJob?.jobId ?? '', listTick),
    [pendingTree, pendingJob?.jobId, listTick],
  )

  // Adaptador do editor (só-leitura) para o preview de um volume já baixado.
  // A árvore de qualquer job do mangá cobre a coleção inteira no disco.
  const pendingEditor = useMemo<TreeEditorApi | null>(
    () => (pendingJob ? api.jobEditor(pendingJob.jobId) : null),
    [pendingJob?.jobId],
  )

  // Consulta o índice SQLite local para saber quais volumes da obra pendente
  // já foram baixados (mesmo após a limpeza das pastas temporárias de imagem).
  const [syncRev, setSyncRev] = useState(0)
  const { data: pendingLibStatus } = useAsync(
    () =>
      pending
        ? api.libraryStatus(pending.title, pending.metadata?.titleEn)
        : Promise.resolve(null),
    [pending?.title, pending?.metadata?.titleEn, syncRev],
  )

  // Detalhes completos dos jobs ativos desta sessão (para diferenciar qual
  // volume está REALMENTE "Baixando" agora vs quais ainda estão "Na fila").
  const activeJobIds = useMemo(
    () => Array.from(new Set(Object.values(volumeJobs))),
    [volumeJobs],
  )
  const { data: volumeJobDetails } = useAsync(async () => {
    const out: Record<string, ChapterTask[]> = {}
    await Promise.all(
      activeJobIds.map(async (id) => {
        try {
          const d = await api.getJob(id)
          out[id] = d.tasks
        } catch {
          // ignora se o job foi removido
        }
      }),
    )
    return out
  }, [activeJobIds.join(','), listTick])

  // Formatos disponíveis no disco por volume (ex.: ['epub'], ['pdf'], ['epub', 'pdf']).
  const volumeFormats = useMemo(() => {
    const m: Record<string, ExportFormat[]> = {}
    if (!pending || !pendingLibStatus?.found) return m
    const epubSet = new Set(pendingLibStatus.epubVolumes ?? [])
    const pdfSet = new Set(pendingLibStatus.pdfVolumes ?? [])
    for (const v of pending.volumes) {
      const num = volumeNumber(v.name)
      if (num == null) continue
      const key = String(num)
      const fmts: ExportFormat[] = []
      if (epubSet.has(key)) fmts.push('epub')
      if (pdfSet.has(key)) fmts.push('pdf')
      if (fmts.length > 0) m[v.name] = fmts
    }
    return m
  }, [pending, pendingLibStatus])

  // Status de cada volume pendente. Se a obra já está sincronizada no SQLite
  // (a verdade real de <Autor>/<Obra>/Volumes/*.{epub,pdf}), o índice SQLite
  // manda e considera o formato selecionado pelo usuário.
  const volumeStatuses = useMemo(() => {
    const m: Record<string, VolumeDlStatus> = {}
    const hasSynced = Boolean(pendingLibStatus?.found)
    const epubSet = new Set(pendingLibStatus?.epubVolumes ?? [])
    const pdfSet = new Set(pendingLibStatus?.pdfVolumes ?? [])
    const allSet = new Set(pendingLibStatus?.volumes ?? [])
    for (const v of pending?.volumes ?? []) {
      const num = volumeNumber(v.name)
      if (num == null) continue
      const key = String(num)
      let isDone = false
      if (hasSynced) {
        if (exportFormat === 'epub') {
          isDone = epubSet.has(key)
        } else if (exportFormat === 'pdf') {
          isDone = pdfSet.has(key)
        } else if (exportFormat === 'both') {
          isDone = epubSet.has(key) && pdfSet.has(key)
        } else {
          isDone = allSet.has(key)
        }
      } else {
        isDone = Boolean(diskCovers[num])
      }
      if (isDone) {
        m[v.name] = 'done'
      }
    }
    for (const [name, jobId] of Object.entries(volumeJobs)) {
      const tasks = volumeJobDetails?.[jobId]?.filter((t) => t.volume === name)
      if (tasks && tasks.length > 0) {
        if (tasks.some((t) => t.status === 'running')) {
          m[name] = 'downloading'
        } else if (tasks.every((t) => t.status === 'completed')) {
          m[name] = 'done'
        } else if (tasks.some((t) => t.status === 'paused')) {
          m[name] = 'paused'
        } else if (tasks.some((t) => t.status === 'failed' || t.status === 'canceled')) {
          m[name] = 'failed'
        } else if (tasks.some((t) => t.status === 'queued')) {
          m[name] = 'queued'
        }
        continue
      }
      const job = list.find((j) => j.jobId === jobId)
      if (!job) {
        m[name] = 'queued'
      } else if (job.status === 'completed') {
        m[name] = 'done'
      } else if (job.status === 'paused') {
        m[name] = 'paused'
      } else if (job.status === 'failed' || job.status === 'canceled') {
        m[name] = 'failed'
      } else {
        m[name] = 'queued'
      }
    }
    return m
  }, [
    volumeJobs,
    volumeJobDetails,
    list,
    pending,
    diskCovers,
    pendingLibStatus,
    exportFormat,
  ])

  async function pause(id: string) {
    try {
      await api.pauseJob(id)
    } catch {
      // ignora erro de rede; reload abaixo atualiza o estado real
    }
    setListTick((t) => t + 1)
  }

  async function cancel(id: string) {
    try {
      await api.cancelJob(id)
    } catch {
      // ignora erro de rede; reload abaixo atualiza o estado real
    }
    setListTick((t) => t + 1)
  }

  // Refaz capítulos que faltaram NO MESMO job (não cria outro card). Não perde o
  // que já baixou. Sem opts = tudo que faltou; opts.volume = só um volume;
  // opts.chapterId = 1 capítulo.
  async function retry(id: string, opts?: RetryOpts) {
    try {
      await api.retryJob(id, opts)
    } catch {
      // ignora erro de rede; reload abaixo atualiza o estado real
    }
    setListTick((t) => t + 1)
  }

  // Remove do histórico. Os arquivos já salvos no disco não são apagados.
  function remove(id: string) {
    setConfirmState({
      title: 'Remover do histórico?',
      message: (
        <>
          Os capítulos já baixados no disco{' '}
          <span className="font-semibold text-neutral-200">NÃO</span> são
          apagados - isto só limpa a entrada aqui da lista.
        </>
      ),
      confirmLabel: 'Remover',
      onConfirm: async () => {
        setConfirmState(null)
        try {
          await api.removeJob(id)
        } catch {
          // ignora: a lista é atualizada a seguir de qualquer forma
        }
        setListTick((t) => t + 1)
      },
    })
  }

  // downloads finalizados mas incompletos (faltam capítulos para refazer)
  const incompleteJobs = list.filter(
    (j) =>
      (j.status === 'failed' || j.status === 'canceled') &&
      j.totalChapters - j.completedChapters > 0,
  )
  const activeCount = list.filter(
    (j) => j.status === 'running' || j.status === 'queued',
  ).length
  const finishedCount = list.filter(
    (j) =>
      j.status === 'completed' ||
      j.status === 'failed' ||
      j.status === 'canceled',
  ).length

  // Limpa de uma vez tudo que já finalizou. Os arquivos no disco não são tocados.
  function clearHistory() {
    setConfirmState({
      title: 'Limpar histórico?',
      message: (
        <>
          Remove as entradas concluídas, falhas e canceladas da lista. Os
          downloads em andamento são mantidos e os arquivos já baixados no disco{' '}
          <span className="font-semibold text-neutral-200">NÃO</span> são
          apagados.
        </>
      ),
      confirmLabel: 'Limpar',
      onConfirm: async () => {
        setConfirmState(null)
        try {
          await api.clearHistory()
        } catch {
          // a lista é atualizada a seguir de qualquer forma
        }
        setListTick((t) => t + 1)
      },
    })
  }

  // Inicia o download dos volumes escolhidos. Um único job (sequencial) por
  // clique - baixar "todos" NÃO dispara vários jobs em paralelo, para não ser
  // agressivo com o site e evitar o bloqueio por "atividade incomum".
  async function startVolumes(vols: VolumeInput[]) {
    if (!pending || vols.length === 0 || staging) return
    setStaging(true)
    const body: DownloadRequest = {
      source: pending.source,
      slug: pending.slug,
      title: pending.title,
      order: pending.order,
      chapters: vols.flatMap((v) => v.chapters),
      volumes: vols,
      epubMode: 'volume',
      epubDirection: 'ltr',
      exportFormat,
      metadata: pending.metadata,
    }
    try {
      const { jobId } = await api.createJob(body)
      // Não removemos mais o volume da lista: ele fica visível e passa a exibir
      // o estado (baixando → baixado). Associamos cada volume ao job criado.
      setVolumeJobs((prev) => {
        const next = { ...prev }
        for (const v of vols) next[v.name] = jobId
        return next
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setLiveErrors((prev) => [
        {
          id: `start-${Date.now()}`,
          jobId: '',
          message: `Falha ao iniciar download: ${msg}`,
          at: Date.now(),
        },
        ...prev,
      ].slice(0, 5))
    } finally {
      setStaging(false)
      setListTick((t) => t + 1)
    }
  }

  const filteredList = list.filter((job) => {
    if (filter === 'active')
      return (
        job.status === 'running' ||
        job.status === 'queued' ||
        job.status === 'paused'
      )
    if (filter === 'done')
      return (
        job.status === 'completed' ||
        job.status === 'failed' ||
        job.status === 'canceled'
      )
    return true
  })

  // Agrupa os jobs pelo mangá pai (source+slug). Cada mangá vira um card só,
  // com seus volumes/downloads aninhados dentro (ver MangaCard).
  const mangaGroups = groupByManga(filteredList)

  const hasPending = pending != null && pending.volumes.length > 0

  // Coluna dos downloads (pasta + lista). Fica sozinha (largura cheia) quando não
  // há volumes para escolher, ou lado a lado com o painel de seleção quando há.
  const downloadsColumn = (
    <div className="flex min-w-0 flex-col gap-5 lg:min-h-0 lg:flex-1">
      {/* Pasta de downloads */}
      <DownloadFolderSection onSynced={() => setSyncRev((r) => r + 1)} />

      {error ? (
        <div className="rounded-xl border border-red-900/40 bg-red-950/30 px-4 py-3 font-mono text-sm text-red-400">
          {error}
        </div>
      ) : list.length === 0 ? (
        <EmptyState />
      ) : (
        <div className="flex flex-col gap-3 lg:min-h-0 lg:flex-1">
          {/* Cabeçalho: contagem e filtros */}
          <DashboardHeader
            total={list.length}
            activeCount={activeCount}
            filter={filter}
            onFilterChange={setFilter}
            canClear={finishedCount > 0}
            onClear={() => void clearHistory()}
          />

          {/* Indicador ao vivo do que está sendo baixado agora (e aviso de EPUB pronto) */}
          <ActiveDownloadBanner
            jobs={list}
            progressMap={progressMap}
            currentChapters={currentChapters}
            buildMap={buildMap}
            epubToast={epubToast}
            onDismissToast={() => setEpubToast(null)}
            errors={liveErrors}
            onDismissError={(id) =>
              setLiveErrors((prev) => prev.filter((err) => err.id !== id))
            }
            onClearErrors={() => setLiveErrors([])}
          />

          {/* Fila global de montagens em background (EPUB / PDF) */}
          <BuildQueuePanel />

          {/* Por que demora: ritmo calmo para não tomar bloqueio */}
          {activeCount > 0 && <PaceNote />}

          {/* Aviso: downloads incompletos que dá para refazer sem perder nada */}
          {incompleteJobs.length > 0 && (
            <IncompleteNotice count={incompleteJobs.length} />
          )}

          {/* Lista de mangás (cada um agrupa seus volumes) - scroll interno;
              no desktop preenche a coluna, no mobile mantém o teto de 60vh. */}
          <div className="retro-scroll max-h-[60vh] space-y-2 overflow-y-auto pr-1 lg:max-h-none lg:min-h-0 lg:flex-1">
            {filteredList.length === 0 ? (
              <div className="py-10 text-center font-mono text-sm text-neutral-600">
                Nenhum download nesta categoria.
              </div>
            ) : (
              mangaGroups.map((g) =>
                g.jobs.length === 1 ? (
                  // Mangá com um único download: mostra o card direto, sem aninhar.
                  <JobCard
                    key={g.jobs[0].jobId}
                    job={g.jobs[0]}
                    jobProgress={progressMap[g.jobs[0].jobId] ?? {}}
                    buildProgress={buildMap[g.jobs[0].jobId]}
                    listTick={listTick}
                    onPause={() => void pause(g.jobs[0].jobId)}
                    onCancel={() => void cancel(g.jobs[0].jobId)}
                    onRetry={(opts) => void retry(g.jobs[0].jobId, opts)}
                    onRemove={() => remove(g.jobs[0].jobId)}
                    onRefresh={() => setListTick((t) => t + 1)}
                  />
                ) : (
                  <MangaCard
                    key={g.key}
                    group={g}
                    progressMap={progressMap}
                    buildMap={buildMap}
                    listTick={listTick}
                    onPause={(id) => void pause(id)}
                    onCancel={(id) => void cancel(id)}
                    onRetry={(id, opts) => void retry(id, opts)}
                    onRemove={remove}
                    onRefresh={() => setListTick((t) => t + 1)}
                  />
                ),
              )
            )}
          </div>
        </div>
      )}
    </div>
  )

  return (
    // Com volumes pendentes, abrimos a página em tela cheia (full-bleed) e a
    // recentramos em max-w-7xl para o layout 50/50 não ficar estreito. Sem eles,
    // a página segue na largura padrão (max-w-5xl do <main>).
    <div
      className={
        hasPending
          ? 'relative left-1/2 w-screen -translate-x-1/2 px-4 sm:px-6'
          : ''
      }
    >
      <div
        className={`mx-auto flex flex-col gap-4 lg:h-[calc(100dvh-10.5rem)] lg:min-h-0 ${hasPending ? 'max-w-7xl' : ''}`}
      >
        {/* Navegação de volta */}
        <Link
          to="/"
          className="flex w-fit shrink-0 items-center gap-1.5 text-sm text-neutral-500 transition-colors hover:text-neutral-200"
        >
          <ArrowLeft size={15} aria-hidden="true" />
          Voltar
        </Link>

        {hasPending ? (
          <div className="grid gap-6 lg:min-h-0 lg:flex-1 lg:grid-cols-2 lg:items-stretch">
            {/* Esquerda: seleção de volumes recém-montados */}
            <div className="flex min-h-0 flex-col gap-3">
              <div className="flex min-h-0 flex-1 flex-col">
                <PendingVolumesPanel
                  pending={pending}
                  busy={staging}
                  statuses={volumeStatuses}
                  volumeFormats={volumeFormats}
                  exportFormat={exportFormat}
                  onChangeExportFormat={setExportFormat}
                  diskCovers={diskCovers}
                  editor={pendingEditor}
                  nameFormat={nameFormat}
                  onChangeFormat={changeFormat}
                  onDownloadVolume={(v) => {
                    if (volumeStatuses[v.name] === 'paused' && volumeJobs[v.name]) {
                      void retry(volumeJobs[v.name])
                      return
                    }
                    void startVolumes([v])
                  }}
                  onDownloadAll={() =>
                    void startVolumes(
                      pending.volumes.filter(
                        (v) => volumeStatuses[v.name] !== 'done',
                      ),
                    )
                  }
                  onDownloadSelected={(vols) => void startVolumes(vols)}
                  onDiscard={() => setPending(null)}
                />
              </div>
            </div>
            {/* Direita: downloads */}
            {downloadsColumn}
          </div>
        ) : (
          downloadsColumn
        )}

        {/* Popup de confirmação da nossa interface (sem alert do browser) */}
        {confirmState && (
          <ConfirmDialog
            title={confirmState.title}
            message={confirmState.message}
            confirmLabel={confirmState.confirmLabel}
            onConfirm={confirmState.onConfirm}
            onCancel={() => setConfirmState(null)}
          />
        )}
      </div>
    </div>
  )
}

// ── Estado vazio ──────────────────────────────────────────────────────────────

function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center gap-4 rounded-xl border border-neutral-800/50 bg-neutral-900/30 py-20 text-center">
      <Clock size={28} className="text-neutral-700" aria-hidden="true" />
      <div className="space-y-1.5">
        <p className="font-mono text-sm text-neutral-500">
          Nenhum download ainda.
        </p>
        <p className="font-mono text-xs text-neutral-700">
          Busque um mangá e escolha capítulos para começar.
        </p>
      </div>
    </div>
  )
}

// ── Seleção de volumes a baixar (vinda da obra) ───────────────────────────────

/** Faixa "Cap. X - Y" a partir de capítulos com campo `number`. */
function numberRange(chs: { number: string }[]): string {
  if (chs.length === 0) return '-'
  const nums = chs
    .map((c) => c.number)
    .sort((a, b) => parseFloat(a) - parseFloat(b))
  const first = nums[0]
  const last = nums[nums.length - 1]
  return first === last ? `Cap. ${first}` : `Cap. ${first} - ${last}`
}

function PendingVolumesPanel({
  pending,
  busy,
  statuses,
  volumeFormats,
  exportFormat,
  onChangeExportFormat,
  diskCovers,
  editor,
  nameFormat,
  onChangeFormat,
  onDownloadVolume,
  onDownloadAll,
  onDownloadSelected,
  onDiscard,
}: {
  pending: PendingDownload
  busy: boolean
  statuses: Record<string, VolumeDlStatus>
  volumeFormats: Record<string, ExportFormat[]>
  exportFormat: ExportFormat
  onChangeExportFormat: (fmt: ExportFormat) => void
  // Número do volume → capa real no disco (para volumes já baixados).
  diskCovers: Record<number, string>
  // Adaptador (só-leitura) para o preview de um volume baixado. null = sem job.
  editor: TreeEditorApi | null
  nameFormat: VolumeNameFormat
  onChangeFormat: (fmt: VolumeNameFormat) => void
  onDownloadVolume: (v: VolumeInput) => void
  onDownloadAll: () => void
  onDownloadSelected: (vols: VolumeInput[]) => void
  onDiscard: () => void
}) {
  // Volume aberto no preview só-leitura (número do volume). null = fechado.
  const [previewVolume, setPreviewVolume] = useState<number | null>(null)
  // Volumes selecionados via checkbox para download em lote personalizado.
  const [selectedVols, setSelectedVols] = useState<Set<string>>(new Set())
  const totalChapters = pending.volumes.reduce(
    (s, v) => s + v.chapters.length,
    0,
  )

  const selectableVolumes = useMemo(
    () =>
      pending.volumes.filter((v) => {
        const s = statuses[v.name] ?? 'idle'
        return s !== 'done' && s !== 'downloading' && s !== 'queued'
      }),
    [pending.volumes, statuses],
  )
  const allSelected =
    selectableVolumes.length > 0 &&
    selectableVolumes.every((v) => selectedVols.has(v.name))

  function toggleVolumeSelection(name: string) {
    setSelectedVols((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  function toggleAllSelection() {
    if (allSelected) {
      setSelectedVols(new Set())
    } else {
      setSelectedVols(new Set(selectableVolumes.map((v) => v.name)))
    }
  }

  // Aba ativa: "safe" (padrão, 1 volume por vez) x "all" (tudo de uma vez).
  const [tab, setTab] = useState<'safe' | 'all'>('safe')

  // Filtro por estado de download (todos/não baixados/baixando/baixados).
  const [statusFilter, setStatusFilter] = useState<VolumeFilter>('all')
  const statusOf = (v: VolumeInput): VolumeDlStatus =>
    statuses[v.name] ?? 'idle'

  // Contagens por estado, para os chips de filtro.
  const counts = useMemo(() => {
    const c = { all: pending.volumes.length, idle: 0, downloading: 0, done: 0 }
    for (const v of pending.volumes) {
      const s = statuses[v.name] ?? 'idle'
      // "failed" volta a contar como não baixado (dá para tentar de novo).
      if (s === 'downloading') c.downloading++
      else if (s === 'done') c.done++
      else c.idle++
    }
    return c
  }, [pending.volumes, statuses])

  // Ordenação dos volumes (padrão: mais antigos primeiro).
  const [sort, setSort] = useState<'recent' | 'old'>('old')

  // Busca por volume (nome ou número de capítulo).
  const [query, setQuery] = useState('')
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return pending.volumes.filter((v) => {
      if (q) {
        const hit =
          v.name.toLowerCase().includes(q) ||
          v.chapters.some((c) => c.number.toLowerCase().includes(q))
        if (!hit) return false
      }
      if (statusFilter === 'all') return true
      const s = statuses[v.name] ?? 'idle'
      if (statusFilter === 'done') return s === 'done'
      if (statusFilter === 'downloading') return s === 'downloading'
      // "não baixados": idle + failed
      return s === 'idle' || s === 'failed'
    })
  }, [pending.volumes, query, statusFilter, statuses])

  // Aplica a ordenação por número de volume (recentes = maiores primeiro).
  const sorted = useMemo(() => {
    const arr = [...filtered]
    arr.sort((a, b) => {
      const na = volumeNumber(a.name) ?? 0
      const nb = volumeNumber(b.name) ?? 0
      return sort === 'recent' ? nb - na : na - nb
    })
    return arr
  }, [filtered, sort])

  // Renderiza as capas em lotes (scroll infinito) para aguentar coleções grandes.
  const { visible, sentinelRef, hasMore } = useIncremental(sorted, 48)

  return (
    <>
    <div className="flex flex-col gap-3 rounded-xl border border-neutral-800 bg-neutral-900 p-4 lg:h-full lg:min-h-0">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center gap-3">
        <Layers size={16} className="text-neutral-400" aria-hidden="true" />
        <div className="min-w-0">
          <Link
            to="/obra/$source/$slug"
            params={{ source: pending.source, slug: pending.slug }}
            className="truncate text-sm font-semibold text-neutral-100 underline-offset-2 hover:text-[#e0483e] hover:underline"
            title="Abrir página do mangá"
          >
            Volumes prontos para baixar
          </Link>
          <p className="truncate text-xs text-neutral-400">
            {pending.title} · {pending.volumes.length}{' '}
            {pending.volumes.length === 1 ? 'volume' : 'volumes'} ·{' '}
            {totalChapters} cap.
          </p>
        </div>
        <button
          type="button"
          onClick={onDiscard}
          disabled={busy}
          className="ml-auto rounded-lg border border-neutral-700 px-3 py-2 text-sm text-neutral-300 transition-colors hover:bg-neutral-800 disabled:opacity-50"
        >
          Descartar
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-neutral-300">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer select-none items-center gap-2 text-xs text-neutral-200">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleAllSelection}
              disabled={selectableVolumes.length === 0 || busy}
              className="h-4 w-4 cursor-pointer rounded border-white/25 bg-neutral-900 accent-[#e0483e] disabled:cursor-not-allowed disabled:opacity-40"
            />
            <span>
              Selecionar todos{' '}
              <span className="font-mono text-[11px] text-neutral-500">
                ({selectedVols.size}/{selectableVolumes.length})
              </span>
            </span>
          </label>
          <ExportFormatSelector
            value={exportFormat}
            onChange={onChangeExportFormat}
            compact
          />
        </div>
        <div className="flex items-center gap-2">
          {selectedVols.size > 0 && (
            <button
              type="button"
              onClick={() => setSelectedVols(new Set())}
              disabled={busy}
              className="rounded-lg border border-white/10 px-2.5 py-1.5 text-[11px] text-neutral-400 transition hover:bg-white/5 hover:text-neutral-200 disabled:opacity-40"
            >
              Limpar
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (selectedVols.size > 0) {
                const chosen = selectableVolumes.filter((v) =>
                  selectedVols.has(v.name),
                )
                if (chosen.length > 0) {
                  onDownloadSelected(chosen)
                  setSelectedVols(new Set())
                }
              } else {
                onDownloadAll()
              }
            }}
            disabled={busy || selectableVolumes.length === 0}
            className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[#e0483e] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#cf3e35] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? (
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            ) : (
              <Download size={12} aria-hidden="true" />
            )}
            {selectedVols.size > 0
              ? `Baixar selecionados (${selectedVols.size})`
              : `Baixar todos (${selectableVolumes.length})`}
          </button>
        </div>
      </div>

      {/* Busca por volume */}
      <div className="relative">
        <Search
          size={14}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-600"
          aria-hidden="true"
        />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar volume ou capítulo… (ex: 003, 3, 42)"
          className="w-full rounded-lg border border-neutral-800 bg-neutral-900/60 py-2 pl-9 pr-9 text-sm placeholder:text-neutral-600 focus:border-neutral-600 focus:outline-none"
          aria-label="Buscar volumes para baixar"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label="Limpar busca"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-neutral-600 transition-colors hover:text-neutral-300"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {/* Filtro por estado de download */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            { key: 'all', label: 'Todos', count: counts.all },
            { key: 'done', label: 'Baixados', count: counts.done },
            { key: 'idle', label: 'Não baixados', count: counts.idle },
            {
              key: 'downloading',
              label: 'Baixando',
              count: counts.downloading,
            },
          ] as const
        ).map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setStatusFilter(f.key)}
            aria-pressed={statusFilter === f.key}
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
              statusFilter === f.key
                ? 'border-violet-500 bg-violet-600/30 text-violet-100'
                : 'border-neutral-800 bg-neutral-900/60 text-neutral-400 hover:text-neutral-200'
            }`}
          >
            {f.label}
            <span
              className={`rounded-full px-1.5 text-[10px] tabular-nums ${
                statusFilter === f.key
                  ? 'bg-violet-500/40 text-violet-50'
                  : 'bg-neutral-800 text-neutral-500'
              }`}
            >
              {f.count}
            </span>
          </button>
        ))}
        {/* Ordenação (padrão: mais antigos) — dropdown de UI próprio */}
        <div className="ml-auto flex items-center gap-1.5 text-[11px] text-neutral-500">
          <ArrowDownUp size={12} aria-hidden="true" />
          <SortMenu
            value={sort}
            onChange={setSort}
            ariaLabel="Ordenar volumes"
            options={
              [
                { value: 'old', label: 'Mais antigos' },
                { value: 'recent', label: 'Mais recentes' },
              ] as const
            }
          />
        </div>
      </div>

      {/* Grade de volumes (rolagem interna para não esticar a página).
          No desktop preenche a coluna; no mobile mantém o teto de 38rem. */}
      <div className="max-h-[38rem] overflow-y-auto overscroll-contain pr-1 [scrollbar-width:thin] lg:max-h-none lg:min-h-0 lg:flex-1">
        {filtered.length === 0 ? (
          <p className="py-10 text-center text-sm text-neutral-600">
            {query
              ? `Nenhum volume encontrado para “${query}”.`
              : statusFilter === 'done'
                ? 'Nenhum volume baixado ainda.'
                : statusFilter === 'downloading'
                  ? 'Nenhum volume baixando agora.'
                  : statusFilter === 'idle'
                    ? 'Todos os volumes já foram baixados.'
                    : 'Nenhum volume.'}
          </p>
        ) : (
          <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
            {visible.map((v) => {
              const s = statusOf(v)
              const done = s === 'done'
              const downloading = s === 'downloading'
              const queued = s === 'queued'
              // Volume já no disco → capa real (1ª página do 1º capítulo); senão, a
              // capa montada (ou o placeholder com o número).
              const num = volumeNumber(v.name)
              const cover =
                (done && num != null ? diskCovers[num] : undefined) ??
                v.coverImage
              // Volume baixado pode ser aberto no preview (só-leitura).
              const canPreview = done && editor != null && num != null
              return (
                <div
                  key={v.name}
                  className={`flex flex-col overflow-hidden rounded-xl border bg-neutral-900/60 transition-colors ${
                    done
                      ? 'border-emerald-500/70 ring-1 ring-emerald-500/40'
                      : downloading
                        ? 'border-sky-500/80 ring-1 ring-sky-500/40'
                        : s === 'failed'
                          ? 'border-red-500/80 ring-2 ring-red-500/40'
                          : queued
                            ? 'border-amber-600/60'
                            : selectedVols.has(v.name)
                              ? 'border-[#e0483e] ring-1 ring-[#e0483e]/50'
                              : 'border-neutral-800'
                  }`}
                >
                  <div
                    className={`relative flex aspect-[3/4] items-center justify-center overflow-hidden ${
                      cover
                        ? ''
                        : 'bg-gradient-to-br from-neutral-800 to-neutral-950'
                    }`}
                  >
                    {cover ? (
                      <img
                        src={cover}
                        alt={`Capa de ${v.name}`}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-1.5 px-2 text-center">
                        <BookOpen
                          size={20}
                          className={
                            done ? 'text-emerald-400' : 'text-neutral-600'
                          }
                          aria-hidden="true"
                        />
                        <span className="font-mono text-sm font-bold text-neutral-300">
                          {v.name}
                        </span>
                      </div>
                    )}
                    <span className="pointer-events-none absolute inset-y-0 left-0 w-1.5 bg-black/40" />
                    {/* Volume baixado: capa clicável abre o preview só-leitura */}
                    {canPreview && (
                      <button
                        type="button"
                        onClick={() => setPreviewVolume(num)}
                        aria-label={`Ver páginas de ${v.name}`}
                        title="Ver páginas (preview)"
                        className="group absolute inset-0 flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400"
                      >
                        <span className="flex items-center gap-1 rounded-full bg-black/70 px-2 py-1 text-[11px] font-semibold text-white opacity-0 transition-opacity group-hover:opacity-100">
                          <Eye size={12} aria-hidden="true" />
                          Ver
                        </span>
                      </button>
                    )}
                    {/* Checkbox de seleção (para volumes ainda não baixados) */}
                    {!done && !downloading && !queued && (
                      <label
                        className="absolute left-1.5 top-1.5 z-10 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md bg-black/70 backdrop-blur-sm transition hover:bg-black/90"
                        onClick={(e) => e.stopPropagation()}
                        title={
                          selectedVols.has(v.name)
                            ? `Desmarcar ${v.name}`
                            : `Selecionar ${v.name}`
                        }
                      >
                        <input
                          type="checkbox"
                          checked={selectedVols.has(v.name)}
                          onChange={() => toggleVolumeSelection(v.name)}
                          aria-label={`Selecionar ${v.name}`}
                          className="h-3.5 w-3.5 cursor-pointer rounded accent-[#e0483e]"
                        />
                      </label>
                    )}
                    {/* Selo de estado sobre a capa */}
                    {done && (
                      <span className="pointer-events-none absolute right-1.5 top-1.5 flex items-center gap-1 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
                        <CheckCircle2 size={11} aria-hidden="true" />
                        Baixado
                      </span>
                    )}
                    {downloading && (
                      <span className="pointer-events-none absolute right-1.5 top-1.5 flex items-center gap-1 rounded-full bg-sky-600 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
                        <Loader2
                          size={11}
                          className="animate-spin"
                          aria-hidden="true"
                        />
                        Baixando
                      </span>
                    )}
                    {queued && (
                      <span className="pointer-events-none absolute right-1.5 top-1.5 flex items-center gap-1 rounded-full bg-amber-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
                        <Clock size={11} aria-hidden="true" />
                        Na fila
                      </span>
                    )}
                    {s === 'paused' && (
                      <span className="pointer-events-none absolute right-1.5 top-1.5 flex items-center gap-1 rounded-full bg-amber-600 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
                        <Pause size={11} aria-hidden="true" />
                        Pausado
                      </span>
                    )}
                    {s === 'failed' && (
                      <span className="pointer-events-none absolute right-1.5 top-1.5 flex items-center gap-1 rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
                        <AlertTriangle size={11} aria-hidden="true" />
                        Erro
                      </span>
                    )}
                  </div>
                  <div className="space-y-0.5 border-t border-neutral-800 px-2.5 py-2">
                    <div className="flex items-center justify-between gap-1">
                      <p className="truncate font-mono text-xs font-bold text-neutral-100">
                        {v.name}
                      </p>
                      <FormatBadges formats={volumeFormats[v.name]} size="xs" />
                    </div>
                    <p className="truncate text-[11px] text-neutral-400">
                      {numberRange(v.chapters)}
                    </p>
                    <p className="text-[10px] text-neutral-600">
                      {v.chapters.length}{' '}
                      {v.chapters.length === 1 ? 'capítulo' : 'capítulos'}
                    </p>
                  </div>
                  {done ? (
                    canPreview ? (
                      <button
                        type="button"
                        onClick={() => setPreviewVolume(num)}
                        aria-label={`Ver páginas de ${v.name}`}
                        className="flex items-center justify-center gap-1.5 border-t border-emerald-500/40 bg-emerald-600/15 px-2.5 py-1.5 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-600/25"
                      >
                        <Eye size={12} aria-hidden="true" />
                        Ver páginas
                      </button>
                    ) : (
                      <div className="flex items-center justify-center gap-1.5 border-t border-emerald-500/40 bg-emerald-600/15 px-2.5 py-1.5 text-xs font-semibold text-emerald-300">
                        <CheckCircle2 size={12} aria-hidden="true" />
                        Baixado
                      </div>
                    )
                  ) : downloading ? (
                    <div className="flex items-center justify-center gap-1.5 border-t border-sky-600/40 bg-sky-600/15 px-2.5 py-1.5 text-xs font-semibold text-sky-300">
                      <Loader2
                        size={12}
                        className="animate-spin"
                        aria-hidden="true"
                      />
                      Baixando…
                    </div>
                  ) : queued ? (
                    <div className="flex items-center justify-center gap-1.5 border-t border-amber-600/40 bg-amber-600/15 px-2.5 py-1.5 text-xs font-semibold text-amber-300">
                      <Clock size={12} aria-hidden="true" />
                      Na fila
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onDownloadVolume(v)}
                      disabled={busy}
                      className="flex items-center justify-center gap-1.5 border-t border-neutral-800 bg-neutral-800/40 px-2.5 py-1.5 text-xs font-medium text-neutral-200 transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {s === 'paused' ? (
                        <>
                          <Play size={12} aria-hidden="true" />
                          Retomar
                        </>
                      ) : s === 'failed' ? (
                        <>
                          <RotateCw size={12} aria-hidden="true" />
                          Baixar de novo
                        </>
                      ) : (
                        <>
                          <Download size={12} aria-hidden="true" />
                          Baixar
                        </>
                      )}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
        {hasMore && (
          <div
            ref={sentinelRef}
            className="py-3 text-center text-[11px] text-neutral-700"
          >
            carregando mais volumes…
          </div>
        )}
      </div>
    </div>

    {/* Preview só-leitura de um volume já baixado (igual "Consertar volumes",
        mas sem nenhuma ação de editar/consertar). */}
    {previewVolume != null && editor && (
      <VolumeEditor
        editor={editor}
        title={pending.title}
        focusVolume={previewVolume}
        readOnly
        onClose={() => setPreviewVolume(null)}
      />
    )}
    </>
  )
}

// ── Aviso de ritmo calmo (por que demora) ─────────────────────────────────────

function PaceNote() {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-sky-900/40 bg-sky-950/20 p-3">
      <Turtle
        size={14}
        className="mt-0.5 shrink-0 text-sky-400"
        aria-hidden="true"
      />
      <p className="text-xs leading-relaxed text-sky-200/70">
        <span className="font-semibold text-sky-200">
          Baixando com calma, de propósito.
        </span>{' '}
        Vamos um capítulo por vez, com pausas, para não disparar o bloqueio do
        site ("atividade incomum na rede"). Pode demorar mais que o normal, mas
        assim é bem mais seguro - e se o site bloquear mesmo assim, o download{' '}
        <span className="font-semibold text-sky-200">
          espera e retoma sozinho
        </span>{' '}
        de onde parou, sem perder nada.
      </p>
    </div>
  )
}

// ── Aviso de downloads incompletos ────────────────────────────────────────────

function IncompleteNotice({ count }: { count: number }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-amber-700/30 bg-amber-950/20 p-4">
      <RotateCcw
        size={14}
        className="mt-0.5 shrink-0 text-amber-400"
        aria-hidden="true"
      />
      <div className="space-y-1">
        <p className="font-mono text-xs font-semibold uppercase tracking-wide text-amber-300">
          {count} download{count !== 1 ? 's' : ''} incompleto
          {count !== 1 ? 's' : ''}
        </p>
        <p className="text-xs leading-relaxed text-amber-200/70">
          Alguns capítulos não terminaram (bloqueio do site, sessão ou rede). O
          que já baixou está salvo no disco. Use{' '}
          <span className="font-semibold">Refazer o que faltou</span> no card
          para baixar só os capítulos restantes - sem repetir os concluídos.
        </p>
      </div>
    </div>
  )
}

// ── Cabeçalho do dashboard (contagem + filtros) ───────────────────────────────

const FILTER_LABELS: Record<FilterMode, string> = {
  all: 'Todos',
  active: 'Ativos',
  done: 'Histórico',
}

function DashboardHeader({
  total,
  activeCount,
  filter,
  onFilterChange,
  canClear,
  onClear,
}: {
  total: number
  activeCount: number
  filter: FilterMode
  onFilterChange: (f: FilterMode) => void
  canClear: boolean
  onClear: () => void
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <span className="font-mono text-xs uppercase tracking-[0.3em] text-neutral-600">
          downloads
        </span>
        <span className="font-mono text-xs text-neutral-700">({total})</span>
        {activeCount > 0 && (
          <span className="flex items-center gap-1 rounded border border-sky-900/60 bg-sky-950/40 px-1.5 py-0.5 font-mono text-[10px] text-sky-400">
            <Loader2 size={9} className="animate-spin" aria-hidden="true" />
            {activeCount} ativo{activeCount !== 1 ? 's' : ''}
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        {canClear && (
          <button
            type="button"
            onClick={onClear}
            className="flex items-center gap-1 rounded-lg border border-neutral-800 px-2.5 py-1 font-mono text-xs text-neutral-500 transition-colors hover:border-neutral-700 hover:text-neutral-300"
          >
            <Trash2 size={11} aria-hidden="true" />
            Limpar histórico
          </button>
        )}
        <div className="flex items-center gap-0.5 rounded-lg border border-neutral-800 bg-neutral-900/60 p-0.5">
          {(['all', 'active', 'done'] as FilterMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onFilterChange(mode)}
              className={`rounded px-2.5 py-1 font-mono text-xs transition-colors ${
                filter === mode
                  ? 'bg-neutral-800 text-neutral-100'
                  : 'text-neutral-500 hover:text-neutral-300'
              }`}
            >
              {FILTER_LABELS[mode]}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

// ── Seletor de pasta de downloads ─────────────────────────────────────────────

function DownloadFolderSection({ onSynced }: { onSynced?: () => void }) {
  const { data, loading, reload } = useAsync(() => api.getSettings(), [])
  const [picking, setPicking] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [pickError, setPickError] = useState<string | null>(null)

  async function handlePickFolder() {
    setPicking(true)
    setPickError(null)
    try {
      await api.pickFolder()
      reload()
    } catch (err) {
      setPickError(err instanceof Error ? err.message : String(err))
    } finally {
      setPicking(false)
    }
  }

  async function handleSync() {
    setSyncing(true)
    setPickError(null)
    setSyncMsg(null)
    try {
      const res = await api.syncLibrary()
      const parts: string[] = []
      if (res.epubVolumes > 0 || res.epubIssues > 0) {
        parts.push(`EPUB: ${res.epubVolumes} vol / ${res.epubIssues} cap`)
      }
      if (res.pdfVolumes > 0 || res.pdfIssues > 0) {
        parts.push(`PDF: ${res.pdfVolumes} vol / ${res.pdfIssues} cap`)
      }
      const fmtSuffix = parts.length > 0 ? ` (${parts.join(' · ')})` : ''
      setSyncMsg(
        `Sincronizado: ${res.works} ${res.works === 1 ? 'obra' : 'obras'} · ${res.volumes} vol · ${res.issues} cap${fmtSuffix}`,
      )
      onSynced?.()
    } catch (err) {
      setPickError(err instanceof Error ? err.message : String(err))
    } finally {
      setSyncing(false)
    }
  }

  return (
    <div className="rounded-xl border border-neutral-800 bg-neutral-900/50 p-4">
      <div className="mb-3 flex items-center gap-2">
        <FolderOpen size={13} className="text-neutral-600" aria-hidden="true" />
        <span className="font-mono text-xs uppercase tracking-[0.25em] text-neutral-500">
          Pasta de downloads
        </span>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 font-mono text-xs text-neutral-600">
          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
          <span>Carregando…</span>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <p className="min-w-0 flex-1 truncate rounded-lg border border-neutral-800 bg-neutral-950/60 px-3 py-2 font-mono text-xs text-neutral-300">
            {data?.downloadDir || '(não definida)'}
          </p>
          <button
            type="button"
            onClick={() => void handleSync()}
            disabled={syncing}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-700/50 bg-emerald-950/30 px-3 py-2 font-mono text-xs text-emerald-200 transition-colors hover:bg-emerald-950/60 disabled:opacity-50"
            title="Reescanear a pasta e atualizar o índice local (SQLite)"
          >
            <RotateCw
              size={12}
              className={syncing ? 'animate-spin' : ''}
              aria-hidden="true"
            />
            {syncing ? 'Sincronizando…' : 'Sincronizar'}
          </button>
          <button
            type="button"
            onClick={() => void handlePickFolder()}
            disabled={picking}
            className="shrink-0 rounded-lg border border-neutral-700 bg-neutral-800 px-3 py-2 font-mono text-xs transition-colors hover:bg-neutral-700 disabled:opacity-50"
          >
            {picking ? 'Abrindo…' : 'Escolher…'}
          </button>
        </div>
      )}

      {syncMsg && (
        <p className="mt-2 font-mono text-xs text-emerald-400">{syncMsg}</p>
      )}
      {pickError && (
        <p className="mt-2 font-mono text-xs text-red-400">{pickError}</p>
      )}
      <p className="mt-2 font-mono text-[10px] text-neutral-700">
        Padrão: pasta Downloads do sistema. Clique em Sincronizar sempre que
        mudar arquivos manualmente.
      </p>
    </div>
  )
}

// ── Ícone de status ───────────────────────────────────────────────────────────

function StatusIcon({
  status,
  size = 15,
}: {
  status: JobStatus
  size?: number
}) {
  if (status === 'running')
    return (
      <Loader2
        size={size}
        className="shrink-0 animate-spin text-sky-400"
        aria-label="Em andamento"
      />
    )
  if (status === 'paused')
    return (
      <PauseCircle
        size={size}
        className="shrink-0 text-amber-400"
        aria-label="Pausado"
      />
    )
  if (status === 'completed')
    return (
      <CheckCircle2
        size={size}
        className="shrink-0 text-emerald-400"
        aria-label="Concluído"
      />
    )
  if (status === 'failed')
    return (
      <XCircle
        size={size}
        className="shrink-0 text-red-400"
        aria-label="Falhou"
      />
    )
  if (status === 'canceled')
    return (
      <XCircle
        size={size}
        className="shrink-0 text-neutral-600"
        aria-label="Cancelado"
      />
    )
  return (
    <Clock
      size={size}
      className="shrink-0 text-neutral-500"
      aria-label="Na fila"
    />
  )
}

// ── Helpers de cor e rótulo ───────────────────────────────────────────────────

const STATUS_LABEL: Record<string, string> = {
  queued: 'Na fila',
  running: 'Baixando',
  paused: 'Pausado',
  completed: 'Concluído',
  failed: 'Falhou',
  canceled: 'Cancelado',
}

const STATUS_COLOR: Record<string, string> = {
  queued: 'text-neutral-500',
  running: 'text-sky-400',
  paused: 'text-amber-400',
  completed: 'text-emerald-400',
  failed: 'text-red-400',
  canceled: 'text-neutral-600',
}

function jobBarClass(status: JobStatus): string {
  if (status === 'running') return 'bar-shimmer'
  if (status === 'paused') return 'bg-amber-500/80'
  if (status === 'completed') return 'bg-emerald-500'
  if (status === 'failed') return 'bg-red-500/80'
  return 'bg-neutral-700'
}

// ── MangaCard (agrupa os downloads de um mesmo mangá pai) ─────────────────────

/** Grupo de jobs (downloads/volumes) de um mesmo mangá pai. */
interface MangaGroup {
  /** Chave estável do mangá: source + slug (ou título como fallback). */
  key: string
  source: string
  title: string
  jobs: JobSummary[]
  /** Somatório de capítulos de todos os downloads do mangá. */
  totalChapters: number
  completedChapters: number
  /** Downloads em andamento/fila neste mangá. */
  activeCount: number
}

/** Agrupa os jobs pelo mangá pai (source+slug) preservando a ordem de aparição. */
function groupByManga(jobs: JobSummary[]): MangaGroup[] {
  const groups: MangaGroup[] = []
  const byKey = new Map<string, MangaGroup>()
  for (const job of jobs) {
    const key = `${job.source}::${job.slug || job.title}`
    let g = byKey.get(key)
    if (!g) {
      g = {
        key,
        source: job.source,
        title: job.title,
        jobs: [],
        totalChapters: 0,
        completedChapters: 0,
        activeCount: 0,
      }
      byKey.set(key, g)
      groups.push(g)
    }
    g.jobs.push(job)
    g.totalChapters += job.totalChapters
    g.completedChapters += job.completedChapters
    if (job.status === 'running' || job.status === 'queued') g.activeCount++
  }
  return groups
}

function MangaCard({
  group,
  progressMap,
  buildMap,
  listTick,
  onPause,
  onCancel,
  onRetry,
  onRemove,
  onRefresh,
}: {
  group: MangaGroup
  progressMap: LiveProgress
  buildMap: Record<string, BuildProgress>
  listTick: number
  onPause: (id: string) => void
  onCancel: (id: string) => void
  onRetry: (id: string, opts?: RetryOpts) => void
  onRemove: (id: string) => void
  onRefresh: () => void
}) {
  // Popup com os volumes do mangá (baixando / concluídos).
  const [expanded, setExpanded] = useState(false)
  // Scroll infinito dos volumes: revela os downloads em lotes.
  const { visible, sentinelRef, hasMore } = useIncremental(group.jobs, 8)

  const buildingJob = group.jobs.find((j) => buildMap[j.jobId] || j.buildPhase)
  const buildingState: BuildProgress | null = buildingJob
    ? buildMap[buildingJob.jobId] ??
      (buildingJob.buildPhase
        ? {
            phase: buildingJob.buildPhase,
            label: buildingJob.buildLabel ?? 'Montando volume…',
            current: buildingJob.buildCurrent ?? 0,
            total: buildingJob.buildTotal ?? 0,
            percent: buildingJob.buildPercent ?? 0,
          }
        : null)
    : null

  const pct =
    group.totalChapters > 0
      ? (group.completedChapters / group.totalChapters) * 100
      : 0
  const displayPct = buildingState ? buildingState.percent : pct
  // Status agregado só para colorir a barra do mangá.
  const status: JobStatus =
    group.activeCount > 0
      ? 'running'
      : group.completedChapters >= group.totalChapters
        ? 'completed'
        : 'failed'
  const volumeCount = group.jobs.length
  // Volumes concluídos (para o rótulo "N volumes baixados").
  const completedVolumes = group.jobs.filter(
    (j) => j.status === 'completed',
  ).length

  return (
    <div className="rounded-xl border border-neutral-800 bg-neutral-900/40">
      {/* Cabeçalho do mangá - clicável para abrir o popup dos volumes */}
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
        aria-haspopup="dialog"
      >
        <BookOpen
          size={16}
          className="shrink-0 text-neutral-400"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 overflow-hidden">
          <p className="truncate text-sm font-semibold leading-snug text-neutral-100">
            {group.title}
          </p>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[11px] text-neutral-400">
              {completedVolumes} volume{completedVolumes !== 1 ? 's' : ''}{' '}
              baixado
              {completedVolumes !== 1 ? 's' : ''}
            </span>
            <span
              className="font-mono text-[11px] text-neutral-700"
              aria-hidden="true"
            >
              ·
            </span>
            <span className="font-mono text-[11px] text-neutral-500">
              {group.completedChapters}/{group.totalChapters} cap.
            </span>
            {buildingState ? (
              <span className="flex items-center gap-1 rounded border border-amber-800/60 bg-amber-950/40 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                <Layers size={9} className="animate-pulse" aria-hidden="true" />
                Montando {Math.round(buildingState.percent)}%
              </span>
            ) : group.activeCount > 0 ? (
              <span className="flex items-center gap-1 rounded border border-sky-900/60 bg-sky-950/40 px-1.5 py-0.5 font-mono text-[10px] text-sky-400">
                <Loader2 size={9} className="animate-spin" aria-hidden="true" />
                {group.activeCount} ativo{group.activeCount !== 1 ? 's' : ''}
              </span>
            ) : null}
          </div>
        </div>

        {/* Barra de progresso agregada (sm e acima) */}
        <div className="hidden w-28 shrink-0 sm:block">
          <div
            className="h-1 overflow-hidden rounded-full bg-neutral-800"
            role="progressbar"
            aria-valuenow={Math.round(displayPct)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={
              buildingState
                ? `Montando ${group.title}: ${Math.round(displayPct)}%`
                : `Progresso de ${group.title}: ${Math.round(displayPct)}%`
            }
          >
            <div
              className={`h-full transition-all duration-500 ${buildingState ? 'bg-gradient-to-r from-amber-500 to-yellow-400' : jobBarClass(status)}`}
              style={{ width: `${Math.max(buildingState ? 2 : 0, displayPct)}%` }}
            />
          </div>
          <p
            className={`mt-0.5 text-right font-mono text-[10px] ${buildingState ? 'text-amber-300' : 'text-neutral-600'}`}
          >
            {Math.round(displayPct)}%
          </p>
        </div>

        <span className="shrink-0 text-neutral-600" aria-hidden="true">
          <ChevronRight size={14} />
        </span>
      </button>

      {/* Popup com os volumes do mangá (baixando / concluídos), scroll infinito */}
      {expanded && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Volumes de ${group.title}`}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setExpanded(false)
          }}
        >
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-neutral-800 bg-neutral-900 shadow-2xl">
            {/* Cabeçalho do popup */}
            <div className="flex items-center gap-3 border-b border-neutral-800 p-4">
              <BookOpen
                size={18}
                className="shrink-0 text-neutral-400"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-semibold text-neutral-100">
                  {group.title}
                </h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[11px] text-neutral-400">
                    {completedVolumes} volume{completedVolumes !== 1 ? 's' : ''}{' '}
                    baixado
                    {completedVolumes !== 1 ? 's' : ''}
                  </span>
                  <span
                    className="font-mono text-[11px] text-neutral-700"
                    aria-hidden="true"
                  >
                    ·
                  </span>
                  <span className="font-mono text-[11px] text-neutral-500">
                    {group.completedChapters}/{group.totalChapters} cap.
                  </span>
                  {group.activeCount > 0 && (
                    <span className="flex items-center gap-1 rounded border border-sky-900/60 bg-sky-950/40 px-1.5 py-0.5 font-mono text-[10px] text-sky-400">
                      <Loader2
                        size={9}
                        className="animate-spin"
                        aria-hidden="true"
                      />
                      {group.activeCount} ativo
                      {group.activeCount !== 1 ? 's' : ''}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                aria-label="Fechar"
                className="shrink-0 rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
              >
                <X size={18} />
              </button>
            </div>
            {/* Corpo rolável com os volumes */}
            <div
              id={`manga-jobs-${group.key}`}
              className="retro-scroll min-h-0 flex-1 space-y-2 overflow-y-auto p-4"
            >
              {visible.map((job) => (
                <JobCard
                  key={job.jobId}
                  job={job}
                  jobProgress={progressMap[job.jobId] ?? {}}
                  buildProgress={buildMap[job.jobId]}
                  listTick={listTick}
                  onPause={() => onPause(job.jobId)}
                  onCancel={() => onCancel(job.jobId)}
                  onRetry={(opts) => onRetry(job.jobId, opts)}
                  onRemove={() => onRemove(job.jobId)}
                  onRefresh={onRefresh}
                />
              ))}
              {hasMore && (
                <div
                  ref={sentinelRef}
                  className="py-2 text-center font-mono text-[10px] text-neutral-700"
                >
                  carregando mais volumes…
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── JobCard (colapsável) ──────────────────────────────────────────────────────

interface JobCardProps {
  job: JobSummary
  jobProgress: Record<string, ChapterProgress>
  buildProgress?: BuildProgress
  listTick: number
  onPause: () => void
  onCancel: () => void
  onRetry: (opts?: RetryOpts) => void
  onRemove: () => void
  /** Recarrega a lista de downloads (ex.: após consertar/apagar na pasta). */
  onRefresh: () => void
}

/** Grupo de capítulos de um mesmo volume dentro de um job. */
interface VolumeGroup {
  /** Nome do volume ("" no modo simples/sem volume). */
  volume: string
  tasks: ChapterTask[]
  /** Índice de cada task no array original (para a galeria de páginas). */
  indices: number[]
  /** Capítulos não concluídos neste volume (fila/falho/cancelado). */
  missing: number
}

/** Agrupa as tasks por volume preservando a ordem de aparição. */
function groupByVolume(tasks: ChapterTask[]): VolumeGroup[] {
  const groups: VolumeGroup[] = []
  const byName = new Map<string, VolumeGroup>()
  tasks.forEach((task, idx) => {
    const vol = task.volume ?? ''
    let g = byName.get(vol)
    if (!g) {
      g = { volume: vol, tasks: [], indices: [], missing: 0 }
      byName.set(vol, g)
      groups.push(g)
    }
    g.tasks.push(task)
    g.indices.push(idx)
    if (task.status !== 'completed') g.missing++
  })
  return groups
}

/** Faixa "Cap. X - Y" de uma lista de tasks. */
function taskRange(tasks: ChapterTask[]): string {
  if (tasks.length === 0) return '-'
  const nums = tasks
    .map((t) => t.chapter.number)
    .sort((a, b) => parseFloat(a) - parseFloat(b))
  const first = nums[0]
  const last = nums[nums.length - 1]
  return first === last ? `Cap. ${first}` : `Cap. ${first} - ${last}`
}

function JobCard({
  job,
  jobProgress,
  buildProgress,
  listTick,
  onPause,
  onCancel,
  onRetry,
  onRemove,
  onRefresh,
}: JobCardProps) {
  const [expanded, setExpanded] = useState(false)
  const [showEpubModal, setShowEpubModal] = useState(false)
  // Adaptador estável do editor "Consertar volumes" para este download.
  const jobEditor = useMemo(() => api.jobEditor(job.jobId), [job.jobId])

  const { data: detail } = useAsync(
    () => api.getJob(job.jobId),
    [job.jobId, listTick],
  )

  // Números dos volumes deste download (distintos, ordenados). Modo simples = [].
  const volNums = useMemo(() => {
    const set = new Set<number>()
    for (const t of detail?.tasks ?? []) {
      const n = t.volume ? volumeNumber(t.volume) : null
      if (n != null) set.add(n)
    }
    return Array.from(set).sort((a, b) => a - b)
  }, [detail])

  // Rótulo do card: "Volume 001" (1 volume) · "Volume 001–003" (vários) · nome do
  // mangá quando não há volume (modo simples).
  const volumeLabel = useMemo(() => {
    if (volNums.length === 0) return job.title
    if (volNums.length === 1)
      return formatVolumeName(volNums[0], { prefix: 'volume', digits: 3 })
    const first = String(volNums[0]).padStart(3, '0')
    const last = String(volNums[volNums.length - 1]).padStart(3, '0')
    return `Volume ${first}–${last}`
  }, [volNums, job.title])

  // Capa real do volume no disco (só depois de concluído). Um volume por card no
  // fluxo normal; com vários, usa o primeiro.
  const { data: jobTree } = useAsync(
    () =>
      job.completedChapters > 0
        ? api.getMangaTree(job.jobId)
        : Promise.resolve(null),
    [job.jobId, job.completedChapters, listTick],
  )
  const jobCover = useMemo(() => {
    if (volNums.length === 0) return null
    return diskCoversFromTree(jobTree, job.jobId, listTick)[volNums[0]] ?? null
  }, [jobTree, job.jobId, volNums, listTick])

  const liveBuild: BuildProgress | null =
    buildProgress ??
    (job.buildPhase
      ? {
          phase: job.buildPhase,
          label: job.buildLabel ?? 'Montando volume…',
          current: job.buildCurrent ?? 0,
          total: job.buildTotal ?? 0,
          percent: job.buildPercent ?? 0,
        }
      : null)
  const isBuilding = liveBuild !== null
  const buildPct = liveBuild
    ? Math.max(0, Math.min(100, Math.round(liveBuild.percent)))
    : 0

  const pct =
    job.totalChapters > 0
      ? (job.completedChapters / job.totalChapters) * 100
      : 0
  const displayPct = isBuilding ? buildPct : pct
  const active = job.status === 'running' || job.status === 'queued'
  const paused = job.status === 'paused'
  const missing = job.totalChapters - job.completedChapters
  const canRetry = !active && !paused && missing > 0

  // Verificação na pasta real: chapterId → {pages, onDisk}. null = ainda não conferido.
  const [diskMap, setDiskMap] = useState<Record<
    string,
    { pages: number; onDisk: boolean }
  > | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [diskRoot, setDiskRoot] = useState('')
  // Editor "Consertar volumes" (folder-first, lê/edita a pasta em disco).
  const [showEditor, setShowEditor] = useState(false)

  async function verifyDisk() {
    setVerifying(true)
    try {
      const res = await api.verifyJob(job.jobId)
      const map: Record<string, { pages: number; onDisk: boolean }> = {}
      for (const t of res.tasks)
        map[t.chapterId] = { pages: t.pages, onDisk: t.onDisk }
      setDiskMap(map)
      setDiskRoot(res.root)
    } catch {
      // silencioso: sem verificação, a UI só não mostra os selos de disco
    } finally {
      setVerifying(false)
    }
  }

  // Nº de capítulos concluídos no histórico que sumiram da pasta real.
  const missingOnDisk = detail
    ? detail.tasks.filter(
        (t) =>
          t.status === 'completed' &&
          diskMap != null &&
          diskMap[t.chapter.id] &&
          !diskMap[t.chapter.id].onDisk,
      ).length
    : 0

  const cardBorderClass = isBuilding
    ? 'border-amber-700/60'
    : job.status === 'running'
      ? 'border-sky-900/50'
      : job.status === 'completed'
        ? 'border-emerald-900/40'
        : job.status === 'failed'
          ? 'border-red-900/40'
          : 'border-neutral-800'

  const cardGlowClass = isBuilding
    ? 'shadow-[0_0_18px_rgba(245,158,11,0.1)]'
    : job.status === 'running'
      ? 'shadow-[0_0_18px_rgba(14,165,233,0.07)]'
      : ''

  return (
    <div
      className={`rounded-xl border bg-neutral-900/60 transition-shadow ${cardBorderClass} ${cardGlowClass}`}
    >
      {/* Cabeçalho - sempre visível, clicável para expandir */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
        aria-expanded={expanded}
        aria-controls={`job-tasks-${job.jobId}`}
      >
        <div className="mt-px shrink-0">
          {isBuilding ? (
            <Layers
              size={15}
              className="animate-pulse text-amber-400"
              aria-label="Montando volume"
            />
          ) : (
            <StatusIcon status={job.status} size={15} />
          )}
        </div>

        {/* Miniatura do volume: capa real quando já no disco, senão o número. */}
        <div className="relative flex aspect-[3/4] w-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-gradient-to-br from-neutral-800 to-neutral-950">
          {jobCover ? (
            <img
              src={jobCover}
              alt={`Capa de ${volumeLabel}`}
              className="h-full w-full object-cover"
            />
          ) : volNums.length > 0 ? (
            <span className="font-mono text-[10px] font-bold text-neutral-400">
              {String(volNums[0]).padStart(3, '0')}
            </span>
          ) : (
            <BookOpen
              size={14}
              className="text-neutral-600"
              aria-hidden="true"
            />
          )}
        </div>

        {/* Título e metadados */}
        <div className="min-w-0 flex-1 overflow-hidden">
          <p className="truncate text-sm font-medium leading-snug text-neutral-100">
            {volumeLabel}
          </p>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
            {isBuilding ? (
              <span className="font-mono text-[11px] font-medium text-amber-300">
                Montando volume
              </span>
            ) : (
              <span
                className={`font-mono text-[11px] ${STATUS_COLOR[job.status] ?? 'text-neutral-500'}`}
              >
                {STATUS_LABEL[job.status] ?? job.status}
              </span>
            )}
            <span
              className="font-mono text-[11px] text-neutral-700"
              aria-hidden="true"
            >
              ·
            </span>
            <span className="font-mono text-[11px] text-neutral-500">
              {isBuilding
                ? liveBuild.label || 'Empacotando páginas…'
                : `${job.completedChapters}/${job.totalChapters} cap.`}
            </span>
            {canRetry && (
              <>
                <span
                  className="font-mono text-[11px] text-neutral-700"
                  aria-hidden="true"
                >
                  ·
                </span>
                <span className="font-mono text-[11px] text-amber-400/90">
                  faltam {missing}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Barra de progresso inline (sm e acima) */}
        <div className="hidden w-28 shrink-0 sm:block">
          <div
            className="h-1 overflow-hidden rounded-full bg-neutral-800"
            role="progressbar"
            aria-valuenow={Math.round(displayPct)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={
              isBuilding
                ? `Montando volume: ${Math.round(displayPct)}%`
                : `Progresso: ${Math.round(displayPct)}%`
            }
          >
            <div
              className={`h-full transition-all duration-500 ${isBuilding ? 'bg-gradient-to-r from-amber-500 to-yellow-400' : jobBarClass(job.status)}`}
              style={{ width: `${Math.max(isBuilding ? 2 : 0, displayPct)}%` }}
            />
          </div>
          <p
            className={`mt-0.5 text-right font-mono text-[10px] ${isBuilding ? 'text-amber-300' : 'text-neutral-600'}`}
          >
            {Math.round(displayPct)}%
          </p>
        </div>

        {/* Ações - stop propagation para não colapsar ao clicar */}
        <div
          className="flex shrink-0 items-center gap-1.5"
          onClick={(e) => e.stopPropagation()}
          role="none"
        >
          {active ? (
            <>
              <button
                type="button"
                onClick={onPause}
                aria-label={`Pausar ${job.title}`}
                className="flex items-center gap-1 rounded border border-amber-800/60 px-2 py-1 font-mono text-[11px] text-amber-300 transition-colors hover:bg-amber-950/40"
              >
                <Pause size={11} aria-hidden="true" />
                Pausar
              </button>
              <button
                type="button"
                onClick={onCancel}
                aria-label={`Cancelar ${job.title}`}
                className="flex items-center gap-1 rounded border border-red-900/60 px-2 py-1 font-mono text-[11px] text-red-400 transition-colors hover:bg-red-950/40"
              >
                <X size={11} aria-hidden="true" />
                Cancelar
              </button>
            </>
          ) : (
            <>
              {paused && (
                <button
                  type="button"
                  onClick={() => onRetry()}
                  aria-label={`Retomar ${job.title}`}
                  className="flex items-center gap-1 rounded border border-sky-800/60 px-2 py-1 font-mono text-[11px] text-sky-300 transition-colors hover:bg-sky-950/40"
                >
                  <Play size={11} aria-hidden="true" />
                  Retomar
                </button>
              )}
              {canRetry && (
                <button
                  type="button"
                  onClick={() => onRetry()}
                  aria-label={`Refazer os capítulos que faltaram de ${job.title}`}
                  className="flex items-center gap-1 rounded border border-amber-800/60 px-2 py-1 font-mono text-[11px] text-amber-300 transition-colors hover:bg-amber-950/40"
                >
                  <RotateCcw size={11} aria-hidden="true" />
                  Refazer o que faltou
                </button>
              )}
              <button
                type="button"
                onClick={onRemove}
                aria-label={`Remover ${job.title} do histórico`}
                className="flex items-center gap-1 rounded border border-neutral-700 px-2 py-1 font-mono text-[11px] text-neutral-400 transition-colors hover:bg-neutral-800"
              >
                <Trash2 size={11} aria-hidden="true" />
                Remover
              </button>
            </>
          )}
          <span className="text-neutral-600" aria-hidden="true">
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </span>
        </div>
      </button>

      {/* Barra de progresso geral (mobile - abaixo do cabeçalho) */}
      <div className="px-4 pb-3 sm:hidden">
        <div
          className="h-1 overflow-hidden rounded-full bg-neutral-800"
          role="progressbar"
          aria-valuenow={Math.round(displayPct)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={`h-full transition-all duration-500 ${isBuilding ? 'bg-gradient-to-r from-amber-500 to-yellow-400' : jobBarClass(job.status)}`}
            style={{ width: `${Math.max(isBuilding ? 2 : 0, displayPct)}%` }}
          />
        </div>
        {isBuilding && (
          <p className="mt-1 font-mono text-[10px] text-amber-300">
            Montando volume · {Math.round(displayPct)}%
          </p>
        )}
      </div>

      {/* Popup de progresso: capítulos do volume, agrupados */}
      {expanded && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Progresso de ${volumeLabel}`}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setExpanded(false)
          }}
        >
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-neutral-800 bg-neutral-900 shadow-2xl">
            {/* Cabeçalho do popup */}
            <div className="flex items-center gap-3 border-b border-neutral-800 p-4">
              <div className="relative flex aspect-[3/4] w-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-gradient-to-br from-neutral-800 to-neutral-950">
                {jobCover ? (
                  <img
                    src={jobCover}
                    alt={`Capa de ${volumeLabel}`}
                    className="h-full w-full object-cover"
                  />
                ) : volNums.length > 0 ? (
                  <span className="font-mono text-[10px] font-bold text-neutral-400">
                    {String(volNums[0]).padStart(3, '0')}
                  </span>
                ) : (
                  <BookOpen
                    size={14}
                    className="text-neutral-600"
                    aria-hidden="true"
                  />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-semibold text-neutral-100">
                  {volumeLabel}
                </h2>
                <p className="font-mono text-[11px] text-neutral-500">
                  {STATUS_LABEL[job.status] ?? job.status} ·{' '}
                  {job.completedChapters}/{job.totalChapters} cap.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                aria-label="Fechar"
                className="shrink-0 rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
              >
                <X size={18} />
              </button>
            </div>
            {/* Corpo rolável */}
            <div
              id={`job-tasks-${job.jobId}`}
              className="min-h-0 flex-1 overflow-y-auto p-4"
            >
              {isBuilding && liveBuild && (
                <div className="mb-3 space-y-2 rounded-lg border border-amber-700/60 bg-amber-950/30 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-1.5 font-semibold text-amber-300">
                      <Layers size={13} className="animate-pulse" aria-hidden="true" />
                      {liveBuild.label || 'Montando arquivo do volume…'}
                    </span>
                    <span className="font-mono font-semibold text-amber-200">
                      {buildPct}%
                    </span>
                  </div>
                  <div
                    className="h-2 w-full overflow-hidden rounded-full bg-neutral-800"
                    role="progressbar"
                    aria-valuenow={buildPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-amber-500 to-yellow-400 transition-all duration-300"
                      style={{ width: `${Math.max(2, buildPct)}%` }}
                    />
                  </div>
                  <p className="font-mono text-[10px] text-amber-200/75">
                    Download dos capítulos finalizado (100%). Montando o volume final — aguarde.
                  </p>
                </div>
              )}
          {/* Conferir na pasta real (o histórico pode dizer baixado à toa) */}
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void verifyDisk()}
              disabled={verifying}
              className="flex items-center gap-1.5 rounded-lg border border-neutral-700 px-2.5 py-1 font-mono text-[11px] text-neutral-300 transition-colors hover:bg-neutral-800 disabled:opacity-50"
              title="Confere se os arquivos estão mesmo na pasta de download"
            >
              {verifying ? (
                <Loader2
                  size={11}
                  className="animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <FolderSearch size={11} aria-hidden="true" />
              )}
              {verifying ? 'Conferindo…' : 'Conferir na pasta'}
            </button>
            {diskMap != null &&
              (missingOnDisk > 0 ? (
                <span className="flex items-center gap-1 font-mono text-[11px] text-red-400">
                  <FileWarning size={11} aria-hidden="true" />
                  {missingOnDisk} capítulo{missingOnDisk !== 1 ? 's' : ''} fora
                  da pasta
                </span>
              ) : (
                <span className="flex items-center gap-1 font-mono text-[11px] text-emerald-400/90">
                  <HardDrive size={11} aria-hidden="true" />
                  tudo confere na pasta
                </span>
              ))}
            {diskRoot && (
              <span
                className="max-w-full truncate font-mono text-[10px] text-neutral-600"
                title={diskRoot}
              >
                {diskRoot}
              </span>
            )}
            {!active && job.completedChapters > 0 && (
              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowEpubModal(true)}
                  className="flex items-center gap-1.5 rounded-lg border border-amber-800/60 bg-amber-950/30 px-2.5 py-1 font-mono text-[11px] text-amber-300 transition-colors hover:bg-amber-950/60"
                  title="Exportar EPUB e/ou PDF por volume ou por capítulo"
                >
                  <BookOpen size={11} aria-hidden="true" />
                  Exportar
                </button>
                <button
                  type="button"
                  onClick={() => setShowEditor(true)}
                  className="flex items-center gap-1.5 rounded-lg border border-neutral-700 px-2.5 py-1 font-mono text-[11px] text-neutral-300 transition-colors hover:bg-neutral-800"
                  title="Reorganizar os volumes na pasta em disco (mover capítulos, capa, corrigir número) sem re-baixar"
                >
                  <Wrench size={11} aria-hidden="true" />
                  Ver & Editar
                </button>
              </div>
            )}
          </div>
          {showEpubModal && (
            <EpubExportModal
              title={volumeLabel}
              volumeCount={volNums.length}
              onExport={(opts) =>
                api.exportJobEpub(job.jobId, {
                  mode: opts.mode,
                  direction: opts.direction,
                  format: opts.format,
                })
              }
              onClose={() => setShowEpubModal(false)}
            />
          )}
          {showEditor && (
            <VolumeEditor
              editor={jobEditor}
              title={job.title}
              // Aberto pela tela de downloads: foca só o volume deste card
              // (com opção de ver todos). Vários volumes = abre com todos.
              focusVolume={volNums.length === 1 ? volNums[0] : undefined}
              // Reflete na hora cada edição (troca de capa, exclusão) na lista.
              onChanged={onRefresh}
              onClose={() => {
                setShowEditor(false)
                // Reflete na hora o que foi mexido na pasta (capas, exclusões):
                // recarrega a árvore/capa e re-confere o disco se já conferido.
                onRefresh()
                if (diskMap) void verifyDisk()
              }}
            />
          )}
          {detail ? (
            detail.tasks.length > 0 ? (
              (() => {
                const groups = groupByVolume(detail.tasks)
                // Só mostra cabeçalhos de volume quando há volumes de verdade.
                const hasVolumes = groups.some((g) => g.volume !== '')
                if (!hasVolumes) {
                  return (
                    <div className="space-y-2">
                      {detail.tasks.map((task, idx) => (
                        <TaskRow
                          key={task.chapter.id}
                          task={task}
                          taskIndex={idx}
                          jobId={job.jobId}
                          liveProgress={jobProgress[task.chapter.number]}
                          onRetryChapter={
                            !active && task.status !== 'completed'
                              ? () => onRetry({ chapterId: task.chapter.id })
                              : undefined
                          }
                          diskInfo={diskMap?.[task.chapter.id]}
                          onRedownload={
                            !active
                              ? () =>
                                  onRetry({
                                    chapterId: task.chapter.id,
                                    force: true,
                                  })
                              : undefined
                          }
                        />
                      ))}
                    </div>
                  )
                }
                return (
                  <div className="space-y-3">
                    {groups.map((g) => (
                      <div
                        key={g.volume || '__none__'}
                        className="rounded-lg border border-neutral-800/70 bg-neutral-950/30"
                      >
                        {/* Cabeçalho do volume */}
                        <div className="flex items-center gap-2 border-b border-neutral-800/60 px-3 py-2">
                          <Layers
                            size={12}
                            className="shrink-0 text-neutral-500"
                            aria-hidden="true"
                          />
                          <span className="font-mono text-xs font-bold text-neutral-200">
                            {g.volume || 'Sem volume'}
                          </span>
                          <span className="font-mono text-[11px] text-neutral-600">
                            {taskRange(g.tasks)}
                          </span>
                          <span
                            className={`font-mono text-[11px] ${
                              g.missing === 0
                                ? 'text-emerald-400/90'
                                : 'text-neutral-400'
                            }`}
                          >
                            · {g.tasks.length - g.missing}/{g.tasks.length}{' '}
                            baixados
                          </span>
                          {g.missing > 0 && (
                            <span className="font-mono text-[11px] text-amber-400/90">
                              · faltam {g.missing}
                            </span>
                          )}
                          {!active && g.missing > 0 && (
                            <button
                              type="button"
                              onClick={() => onRetry({ volume: g.volume })}
                              aria-label={`Refazer o que faltou do volume ${g.volume || 'sem volume'}`}
                              className="ml-auto flex items-center gap-1 rounded border border-amber-800/60 px-2 py-0.5 font-mono text-[10px] text-amber-300 transition-colors hover:bg-amber-950/40"
                            >
                              <RotateCcw size={10} aria-hidden="true" />
                              Refazer volume
                            </button>
                          )}
                        </div>
                        {/* Capítulos do volume */}
                        <div className="space-y-2 px-3 py-2.5">
                          {g.tasks.map((task, i) => (
                            <TaskRow
                              key={task.chapter.id}
                              task={task}
                              taskIndex={g.indices[i]}
                              jobId={job.jobId}
                              liveProgress={jobProgress[task.chapter.number]}
                              onRetryChapter={
                                !active && task.status !== 'completed'
                                  ? () =>
                                      onRetry({ chapterId: task.chapter.id })
                                  : undefined
                              }
                              diskInfo={diskMap?.[task.chapter.id]}
                              onRedownload={
                                !active
                                  ? () =>
                                      onRetry({
                                        chapterId: task.chapter.id,
                                        force: true,
                                      })
                                  : undefined
                              }
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )
              })()
            ) : (
              <p className="py-2 font-mono text-xs text-neutral-600">
                Sem capítulos registrados.
              </p>
            )
          ) : (
            <div className="flex items-center gap-2 py-2 font-mono text-xs text-neutral-600">
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              Carregando capítulos…
            </div>
          )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── TaskRow ───────────────────────────────────────────────────────────────────

interface TaskRowProps {
  task: ChapterTask
  taskIndex: number
  jobId: string
  liveProgress: ChapterProgress | undefined
  /** Re-baixa só este capítulo. Ausente = sem ação (concluído ou job ativo). */
  onRetryChapter?: () => void
  /** Resultado da verificação em disco deste capítulo (se já conferido). */
  diskInfo?: { pages: number; onDisk: boolean }
  /** Re-baixa este capítulo mesmo já concluído (arquivos sumiram da pasta). */
  onRedownload?: () => void
}

function TaskRow({
  task,
  taskIndex,
  jobId,
  liveProgress,
  onRetryChapter,
  diskInfo,
  onRedownload,
}: TaskRowProps) {
  const [showGallery, setShowGallery] = useState(false)
  // Histórico diz concluído, mas os arquivos não estão na pasta real.
  const missingOnDisk =
    task.status === 'completed' && diskInfo !== undefined && !diskInfo.onDisk

  const page =
    task.status === 'running' ? (liveProgress?.page ?? task.page) : task.page
  const totalPages =
    task.status === 'running'
      ? (liveProgress?.totalPages ?? task.totalPages)
      : task.totalPages
  const pct = totalPages > 0 ? (page / totalPages) * 100 : 0

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <StatusIcon status={task.status} size={13} />

        {/* Nome do capítulo */}
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-neutral-400">
          Cap.{' '}
          <span className="font-medium text-neutral-200">
            {task.chapter.number}
          </span>
          {task.chapter.title && task.chapter.title !== task.chapter.number && (
            <span className="text-neutral-600"> - {task.chapter.title}</span>
          )}
        </span>

        {/* Contador de páginas (running) */}
        {task.status === 'running' && totalPages > 0 && (
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-sky-400/80">
            {page}/{totalPages}p
          </span>
        )}

        {/* Estado no disco (após "Conferir na pasta") */}
        {task.status === 'completed' && diskInfo && diskInfo.onDisk && (
          <span
            className="flex shrink-0 items-center gap-1 font-mono text-[10px] text-emerald-500/80"
            title={`${diskInfo.pages} páginas na pasta`}
          >
            <HardDrive size={10} aria-hidden="true" />
            {diskInfo.pages}p
          </span>
        )}
        {missingOnDisk && (
          <span
            className="flex shrink-0 items-center gap-1 font-mono text-[10px] text-red-400"
            title="O histórico diz baixado, mas os arquivos não estão na pasta (movidos ou apagados)"
          >
            <FileWarning size={10} aria-hidden="true" />
            fora da pasta
          </span>
        )}

        {/* Botão de preview (completed e presente no disco) */}
        {task.status === 'completed' && !missingOnDisk && (
          <button
            type="button"
            onClick={() => setShowGallery(true)}
            className="flex shrink-0 items-center gap-1 rounded border border-neutral-800 px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 transition-colors hover:border-neutral-700 hover:text-neutral-300"
            aria-label={`Visualizar páginas do capítulo ${task.chapter.number}`}
          >
            <Eye size={10} aria-hidden="true" />
            ver
          </button>
        )}

        {/* Re-baixar quando os arquivos sumiram da pasta */}
        {missingOnDisk && onRedownload && (
          <button
            type="button"
            onClick={onRedownload}
            className="flex shrink-0 items-center gap-1 rounded border border-amber-800/60 px-1.5 py-0.5 font-mono text-[10px] text-amber-300 transition-colors hover:bg-amber-950/40"
            aria-label={`Re-baixar o capítulo ${task.chapter.number} que sumiu da pasta`}
            title="Re-baixar este capítulo para a pasta"
          >
            <RotateCw size={10} aria-hidden="true" />
            re-baixar
          </button>
        )}

        {/* Erro resumido */}
        {task.status === 'failed' && task.error && (
          <span
            className="max-w-[140px] shrink-0 truncate font-mono text-[10px] text-red-400/70"
            title={task.error}
          >
            {task.error}
          </span>
        )}

        {/* Reload: re-baixa só este capítulo (falho/fila/cancelado) */}
        {onRetryChapter && (
          <button
            type="button"
            onClick={onRetryChapter}
            className="flex shrink-0 items-center gap-1 rounded border border-amber-800/60 px-1.5 py-0.5 font-mono text-[10px] text-amber-300 transition-colors hover:bg-amber-950/40"
            aria-label={`Re-baixar o capítulo ${task.chapter.number}`}
            title="Re-baixar este capítulo"
          >
            <RotateCw size={10} aria-hidden="true" />
            re-baixar
          </button>
        )}
      </div>

      {/* Barra de progresso de página (running) */}
      {task.status === 'running' && totalPages > 0 && (
        <div
          className="ml-5 h-px overflow-hidden rounded-full bg-neutral-800"
          role="progressbar"
          aria-valuenow={Math.round(pct)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Cap. ${task.chapter.number}: ${page} de ${totalPages} páginas`}
        >
          <div
            className="bar-shimmer h-full transition-all duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
      )}

      {/* Galeria de páginas */}
      {showGallery && (
        <PageGallery
          jobId={jobId}
          taskIndex={taskIndex}
          chapterNumber={task.chapter.number}
          onClose={() => setShowGallery(false)}
        />
      )}
    </div>
  )
}
