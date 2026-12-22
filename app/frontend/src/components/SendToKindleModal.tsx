import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FolderOpen,
  HelpCircle,
  Loader2,
  Mail,
  RefreshCw,
  Send,
  Settings2,
  Usb,
  X,
  XCircle,
} from 'lucide-react'
import {
  api,
  type KindleConverterInfo,
  type KindleDevice,
  type KindleFileItem,
  type KindleSendItemResult,
  type KindleSMTPConfig,
  type KindleUSBConfig,
  type KindleUSBItemResult,
} from '~/api/client'
import { Button } from '~/components/ui'

interface SendToKindleModalProps {
  author: string
  workName: string
  onClose: () => void
}

type Tab = 'remote' | 'web' | 'usb'

const SMTP_PRESETS: Array<{ label: string; host: string; port: number; security: 'starttls' | 'tls' }> = [
  { label: 'Gmail', host: 'smtp.gmail.com', port: 587, security: 'starttls' },
  { label: 'Outlook / Hotmail', host: 'smtp-mail.outlook.com', port: 587, security: 'starttls' },
  { label: 'iCloud', host: 'smtp.mail.me.com', port: 587, security: 'starttls' },
]

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatGB(bytes: number): string {
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function SendToKindleModal({ author, workName, onClose }: SendToKindleModalProps) {
  const [tab, setTab] = useState<Tab>('remote')
  const [files, setFiles] = useState<KindleFileItem[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loadingFiles, setLoadingFiles] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Remote (SMTP) state
  const [smtp, setSmtp] = useState<KindleSMTPConfig>({
    kindleEmail: '',
    fromEmail: '',
    smtpHost: 'smtp.gmail.com',
    smtpPort: 587,
    smtpUser: '',
    security: 'starttls',
    maxFileMB: 18,
  })
  const [password, setPassword] = useState('')
  const [passwordConfigured, setPasswordConfigured] = useState(false)
  const [showSmtpForm, setShowSmtpForm] = useState(false)
  const [showRemoteTutorial, setShowRemoteTutorial] = useState(false)
  const [savingSmtp, setSavingSmtp] = useState(false)
  const [testingSmtp, setTestingSmtp] = useState(false)
  const [smtpMsg, setSmtpMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [optimizeOversized, setOptimizeOversized] = useState(true)
  const [sendingRemote, setSendingRemote] = useState(false)
  const [remoteResults, setRemoteResults] = useState<KindleSendItemResult[] | null>(null)
  const [remoteProgress, setRemoteProgress] = useState<{
    done: number
    total: number
    currentFile: string
  } | null>(null)
  const [remoteItemState, setRemoteItemState] = useState<
    Record<string, 'queued' | 'sending' | 'sent' | 'failed' | 'skipped_too_large'>
  >({})

  // USB state
  const [devices, setDevices] = useState<KindleDevice[]>([])
  const [converters, setConverters] = useState<KindleConverterInfo[]>([])
  const [usbCfg, setUsbCfg] = useState<KindleUSBConfig>({
    mode: 'convert',
    converter: 'calibre',
    outputFormat: 'azw3',
    folderLayout: 'author_work',
    overwrite: false,
    customMount: '',
  })
  const [selectedMount, setSelectedMount] = useState('')
  const [loadingUsb, setLoadingUsb] = useState(false)
  const [savingUsb, setSavingUsb] = useState(false)
  const [showUsbTutorial, setShowUsbTutorial] = useState(false)
  const [sendingUsb, setSendingUsb] = useState(false)
  const [usbMsg, setUsbMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [usbResults, setUsbResults] = useState<KindleUSBItemResult[] | null>(null)
  const [revealingPath, setRevealingPath] = useState<string | null>(null)

  async function handleReveal(path: string) {
    setRevealingPath(path)
    setError(null)
    try {
      await api.revealKindleFile(path)
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setRevealingPath(null)
    }
  }
  const [usbProgress, setUsbProgress] = useState<{
    done: number
    total: number
    currentFile: string
  } | null>(null)
  const [usbItemState, setUsbItemState] = useState<
    Record<string, 'queued' | 'sending' | 'copied' | 'converted_and_copied' | 'skipped_exists' | 'failed'>
  >({})

  useEffect(() => {
    let alive = true
    Promise.all([
      api.listKindleFiles(author, workName),
      api.getKindleSMTP(),
      api.getKindleUSBConfig(),
    ])
      .then(([fileList, smtpStatus, savedUsb]) => {
        if (!alive) return
        setFiles(fileList)
        setSelected(new Set(fileList.map((f) => f.path)))
        setSmtp({
          kindleEmail: smtpStatus.kindleEmail || '',
          fromEmail: smtpStatus.fromEmail || '',
          smtpHost: smtpStatus.smtpHost || 'smtp.gmail.com',
          smtpPort: smtpStatus.smtpPort || 587,
          smtpUser: smtpStatus.smtpUser || '',
          security: smtpStatus.security || 'starttls',
          maxFileMB: smtpStatus.maxFileMB || 18,
        })
        setPasswordConfigured(smtpStatus.passwordConfigured)
        if (!smtpStatus.kindleEmail || !smtpStatus.fromEmail || !smtpStatus.passwordConfigured) {
          setShowSmtpForm(true)
          setShowRemoteTutorial(true)
        }
        setUsbCfg(savedUsb)
      })
      .catch((e) => {
        if (alive) setError(errMsg(e))
      })
      .finally(() => {
        if (alive) setLoadingFiles(false)
      })
    void refreshUsb()
    return () => {
      alive = false
    }
  }, [author, workName])

  async function refreshUsb() {
    setLoadingUsb(true)
    try {
      const res = await api.getKindleUSBDevices()
      setDevices(res.devices)
      setConverters(res.converters)
      if (res.devices.length > 0) {
        setSelectedMount((prev) =>
          res.devices.some((d) => d.mountPath === prev) ? prev : res.devices[0].mountPath,
        )
      }
    } catch (e) {
      setUsbMsg({ ok: false, text: errMsg(e) })
    } finally {
      setLoadingUsb(false)
    }
  }

  const allSelected = files.length > 0 && selected.size === files.length
  const oversizedCount = useMemo(
    () =>
      files.filter(
        (f) => selected.has(f.path) && f.sizeBytes > (smtp.maxFileMB || 18) * 1024 * 1024,
      ).length,
    [files, selected, smtp.maxFileMB],
  )

  function toggleAll() {
    if (allSelected) {
      setSelected(new Set())
    } else {
      setSelected(new Set(files.map((f) => f.path)))
    }
  }

  function toggleOne(path: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  async function handleSaveSmtp() {
    setSavingSmtp(true)
    setSmtpMsg(null)
    try {
      const saved = await api.saveKindleSMTP({
        ...smtp,
        password: password.trim() || undefined,
      })
      setPasswordConfigured(saved.passwordConfigured)
      setPassword('')
      setSmtpMsg({ ok: true, text: 'Configuração SMTP salva no SQLite local.' })
    } catch (e) {
      setSmtpMsg({ ok: false, text: errMsg(e) })
    } finally {
      setSavingSmtp(false)
    }
  }

  async function handleTestSmtp() {
    setTestingSmtp(true)
    setSmtpMsg(null)
    try {
      const res = await api.testKindleSMTP({
        ...smtp,
        password: password.trim() || undefined,
      })
      if (res.ok) {
        setSmtpMsg({ ok: true, text: 'Conexão SMTP validada com sucesso!' })
      } else {
        setSmtpMsg({ ok: false, text: res.error || 'Falha ao autenticar no SMTP.' })
      }
    } catch (e) {
      setSmtpMsg({ ok: false, text: errMsg(e) })
    } finally {
      setTestingSmtp(false)
    }
  }

  async function handleSendRemote() {
    const filePaths = files.filter((f) => selected.has(f.path)).map((f) => f.path)
    if (filePaths.length === 0) return
    setSendingRemote(true)
    setError(null)
    setRemoteResults([])
    const initial: Record<string, 'queued' | 'sending' | 'sent' | 'failed' | 'skipped_too_large'> = {}
    for (const p of filePaths) initial[p] = 'queued'
    setRemoteItemState(initial)
    setRemoteProgress({ done: 0, total: filePaths.length, currentFile: '' })

    const collected: KindleSendItemResult[] = []
    try {
      for (let i = 0; i < filePaths.length; i++) {
        const path = filePaths[i]
        const fileName = files.find((f) => f.path === path)?.name || path
        setRemoteItemState((prev) => ({ ...prev, [path]: 'sending' }))
        setRemoteProgress({ done: i, total: filePaths.length, currentFile: fileName })

        try {
          const [res] = await api.sendKindleRemote([path], optimizeOversized)
          if (res) {
            collected.push(res)
            setRemoteItemState((prev) => ({ ...prev, [path]: res.status }))
            setRemoteResults([...collected])
          }
        } catch (e) {
          const msg = errMsg(e)
          const failItem: KindleSendItemResult = {
            filePath: path,
            fileName,
            sizeBytes: files.find((f) => f.path === path)?.sizeBytes ?? 0,
            status: 'failed',
            error: msg,
          }
          collected.push(failItem)
          setRemoteItemState((prev) => ({ ...prev, [path]: 'failed' }))
          setRemoteResults([...collected])
          if (msg.includes('não configurado')) {
            setError(msg)
            break
          }
        }
        setRemoteProgress({ done: i + 1, total: filePaths.length, currentFile: '' })
      }
    } finally {
      setSendingRemote(false)
    }
  }

  async function handleSaveUsbConfig(next: KindleUSBConfig) {
    setUsbCfg(next)
    setSavingUsb(true)
    setUsbMsg(null)
    try {
      const saved = await api.saveKindleUSBConfig(next)
      setUsbCfg(saved)
      setUsbMsg({ ok: true, text: 'Preferências USB salvas.' })
      await refreshUsb()
    } catch (e) {
      setUsbMsg({ ok: false, text: errMsg(e) })
    } finally {
      setSavingUsb(false)
    }
  }

  async function handleSendUsb() {
    const filePaths = files.filter((f) => selected.has(f.path)).map((f) => f.path)
    if (filePaths.length === 0) return
    setSendingUsb(true)
    setError(null)
    setUsbResults([])
    const initial: Record<
      string,
      'queued' | 'sending' | 'copied' | 'converted_and_copied' | 'skipped_exists' | 'failed'
    > = {}
    for (const p of filePaths) initial[p] = 'queued'
    setUsbItemState(initial)
    setUsbProgress({ done: 0, total: filePaths.length, currentFile: '' })

    const collected: KindleUSBItemResult[] = []
    try {
      for (let i = 0; i < filePaths.length; i++) {
        const path = filePaths[i]
        const fileName = files.find((f) => f.path === path)?.name || path
        setUsbItemState((prev) => ({ ...prev, [path]: 'sending' }))
        setUsbProgress({ done: i, total: filePaths.length, currentFile: fileName })

        try {
          const [res] = await api.sendKindleUSB({
            mountPath: selectedMount || undefined,
            filePaths: [path],
            mode: usbCfg.mode,
            overwrite: usbCfg.overwrite,
          })
          if (res) {
            collected.push(res)
            setUsbItemState((prev) => ({ ...prev, [path]: res.status }))
            setUsbResults([...collected])
          }
        } catch (e) {
          const msg = errMsg(e)
          const failItem: KindleUSBItemResult = {
            sourcePath: path,
            fileName,
            sizeBytes: files.find((f) => f.path === path)?.sizeBytes ?? 0,
            format: usbCfg.outputFormat,
            status: 'failed',
            error: msg,
          }
          collected.push(failItem)
          setUsbItemState((prev) => ({ ...prev, [path]: 'failed' }))
          setUsbResults([...collected])
          if (msg.includes('nenhum Kindle detectado') || msg.includes('conversor não encontrado')) {
            setError(msg)
            break
          }
        }
        setUsbProgress({ done: i + 1, total: filePaths.length, currentFile: '' })
      }
      await refreshUsb()
    } finally {
      setSendingUsb(false)
    }
  }

  const activeConverter = converters.find((c) => c.id === usbCfg.converter)

  const remoteDisabledReason = sendingRemote
    ? 'Envio em andamento…'
    : loadingFiles
      ? 'Carregando arquivos EPUB…'
      : files.length === 0
        ? 'Nenhum arquivo .epub encontrado para esta obra.'
        : selected.size === 0
          ? 'Selecione ao menos 1 arquivo EPUB para enviar.'
          : null

  const usbDisabledReason = sendingUsb
    ? 'Transferência em andamento…'
    : loadingFiles
      ? 'Carregando arquivos EPUB…'
      : files.length === 0
        ? 'Nenhum arquivo .epub encontrado para esta obra.'
        : selected.size === 0
          ? 'Selecione ao menos 1 arquivo EPUB para transferir.'
          : devices.length === 0
            ? 'Nenhum Kindle detectado. Conecte via USB e clique em Atualizar, ou informe e salve a pasta manual.'
            : null

  const activeDisabledReason =
    tab === 'usb' ? usbDisabledReason : tab === 'remote' ? remoteDisabledReason : null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kindle-modal-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-line bg-paper shadow-xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-line bg-surface px-5 py-4">
          <div className="min-w-0">
            <p className="text-[11px] font-medium tracking-[0.14em] text-hanko uppercase">
              Enviar para Kindle
            </p>
            <h2
              id="kindle-modal-title"
              className="font-serif truncate text-lg font-semibold text-ink"
            >
              {workName}
            </h2>
            <p className="text-xs text-ink-muted">{author}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-ink-muted transition-colors hover:bg-sunk hover:text-ink"
            aria-label="Fechar"
          >
            <X size={18} />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-line bg-surface px-5">
          <button
            type="button"
            onClick={() => {
              setTab('remote')
              setError(null)
            }}
            className={`flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold transition-colors ${
              tab === 'remote'
                ? 'border-hanko text-hanko'
                : 'border-transparent text-ink-secondary hover:text-ink'
            }`}
          >
            <Mail size={14} />
            E-mail (SMTP)
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('web')
              setError(null)
            }}
            className={`flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold transition-colors ${
              tab === 'web'
                ? 'border-hanko text-hanko'
                : 'border-transparent text-ink-secondary hover:text-ink'
            }`}
          >
            <ExternalLink size={14} />
            Web (até 200 MB)
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('usb')
              setError(null)
              void refreshUsb()
            }}
            className={`flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold transition-colors ${
              tab === 'usb'
                ? 'border-hanko text-hanko'
                : 'border-transparent text-ink-secondary hover:text-ink'
            }`}
          >
            <Usb size={14} />
            USB (Plugar no PC)
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && (
            <div className="flex items-start gap-2 rounded-md border border-hanko/40 bg-hanko-soft px-3 py-2 text-xs text-hanko">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* File selector */}
          <section className="space-y-2 rounded-md border border-line bg-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                <BookOpen size={13} className="text-hanko" />
                Arquivos EPUB ({selected.size}/{files.length})
              </span>
              {files.length > 0 && (
                <button
                  type="button"
                  onClick={toggleAll}
                  className="text-[11px] font-medium text-ink-muted underline decoration-line-strong underline-offset-2 hover:text-ink"
                >
                  {allSelected ? 'Desmarcar todos' : 'Selecionar todos'}
                </button>
              )}
            </div>

            {loadingFiles ? (
              <div className="flex items-center gap-2 py-3 text-xs text-ink-muted">
                <Loader2 size={13} className="animate-spin" />
                Listando arquivos EPUB...
              </div>
            ) : files.length === 0 ? (
              <p className="py-2 text-xs text-ink-muted">
                Nenhum arquivo <code>.epub</code> encontrado para esta obra. Clique em Sincronizar na Biblioteca.
              </p>
            ) : (
              <ul className="max-h-36 space-y-1 overflow-y-auto pr-1">
                {files.map((f) => {
                  const isOversized =
                    tab === 'remote' && f.sizeBytes > (smtp.maxFileMB || 18) * 1024 * 1024
                  const itemStatus =
                    tab === 'remote' ? remoteItemState[f.path] : usbItemState[f.path]
                  return (
                    <li
                      key={f.path}
                      className={`flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-xs transition-colors ${
                        itemStatus === 'sending'
                          ? 'border-hanko bg-hanko-soft/40'
                          : 'border-line/70 bg-paper'
                      }`}
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selected.has(f.path)}
                          onChange={() => toggleOne(f.path)}
                          disabled={sendingRemote || sendingUsb}
                          className="accent-hanko"
                        />
                        <span className="rounded bg-sunk px-1.5 py-0.5 text-[10px] font-semibold uppercase text-ink-secondary">
                          {f.kind === 'volume' ? 'VOL' : 'CAP'}
                        </span>
                        <span className="truncate text-ink">{f.name}</span>
                      </label>
                      <div className="flex shrink-0 items-center gap-2">
                        {itemStatus === 'queued' && (
                          <span className="text-[10px] font-medium text-ink-muted">Na fila</span>
                        )}
                        {itemStatus === 'sending' && (
                          <span className="flex items-center gap-1 text-[10px] font-semibold text-hanko">
                            <Loader2 size={11} className="animate-spin" />
                            {tab === 'remote' ? 'Enviando' : 'Transferindo'}
                          </span>
                        )}
                        {(itemStatus === 'sent' ||
                          itemStatus === 'copied' ||
                          itemStatus === 'converted_and_copied') && (
                          <span className="flex items-center gap-1 text-[10px] font-semibold text-emerald-700">
                            <CheckCircle2 size={11} />
                            {itemStatus === 'sent' ? 'Enviado' : 'OK'}
                          </span>
                        )}
                        {itemStatus === 'skipped_exists' && (
                          <span className="text-[10px] font-semibold text-amber-700">Já existe</span>
                        )}
                        {(itemStatus === 'failed' || itemStatus === 'skipped_too_large') && (
                          <span className="flex items-center gap-1 text-[10px] font-semibold text-hanko">
                            <XCircle size={11} />
                            {itemStatus === 'skipped_too_large' ? 'Grande' : 'Erro'}
                          </span>
                        )}
                        <span
                          className={`tabular-nums text-[11px] ${
                            isOversized ? 'font-semibold text-hanko' : 'text-ink-muted'
                          }`}
                          title={
                            isOversized
                              ? `Acima do limite configurado de ${smtp.maxFileMB} MB`
                              : undefined
                          }
                        >
                          {formatMB(f.sizeBytes)}
                        </span>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          {/* REMOTE TAB */}
          {tab === 'remote' && (
            <div className="space-y-3">
              {/* Tutorial */}
              <div className="overflow-hidden rounded-md border border-line bg-surface">
                <button
                  type="button"
                  onClick={() => setShowRemoteTutorial((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-ink hover:bg-sunk/60"
                >
                  <span className="flex items-center gap-1.5">
                    <HelpCircle size={14} className="text-hanko" />
                    Tutorial: como configurar sua conta Kindle para envio por e-mail
                  </span>
                  {showRemoteTutorial ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {showRemoteTutorial && (
                  <ol className="list-decimal space-y-1.5 border-t border-line bg-paper px-7 py-3 text-xs leading-relaxed text-ink-secondary">
                    <li>
                      No site da Amazon, acesse{' '}
                      <strong className="text-ink">
                        Conta e listas → Gerenciar seu conteúdo e dispositivos → Preferências → Configurações de documentos pessoais
                      </strong>
                      .
                    </li>
                    <li>
                      Copie o seu <strong className="text-ink">endereço de e-mail @kindle.com</strong> e cole no campo{' '}
                      <em>E-mail do Kindle</em> abaixo.
                    </li>
                    <li>
                      Em <strong className="text-ink">Lista de e-mails aprovados para documentos pessoais</strong>,
                      adicione o e-mail que será usado como remetente (ex.: seu Gmail, Outlook ou iCloud).
                    </li>
                    <li>
                      <em>(Opcional)</em> Deixe o <strong className="text-ink">Arquivamento de documentos pessoais</strong>{' '}
                      ativado para sincronizar seus mangás na nuvem entre Kindle e app.
                    </li>
                    <li>
                      <strong className="text-ink">Senha de App (Gmail/iCloud/Outlook):</strong> se você usa
                      verificação em duas etapas, gere uma <em>Senha de App</em> no painel de segurança do seu
                      provedor de e-mail — a senha normal da conta não funciona em SMTP.
                    </li>
                  </ol>
                )}
              </div>

              {/* SMTP config toggle */}
              <div className="overflow-hidden rounded-md border border-line bg-surface">
                <button
                  type="button"
                  onClick={() => setShowSmtpForm((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-ink hover:bg-sunk/60"
                >
                  <span className="flex items-center gap-1.5">
                    <Settings2 size={14} className="text-hanko" />
                    Configurações SMTP
                    {passwordConfigured && smtp.kindleEmail ? (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                        Configurado
                      </span>
                    ) : (
                      <span className="rounded bg-hanko-soft px-1.5 py-0.5 text-[10px] font-semibold text-hanko">
                        Pendente
                      </span>
                    )}
                  </span>
                  {showSmtpForm ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>

                {showSmtpForm && (
                  <div className="space-y-3 border-t border-line bg-paper p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-ink-muted">Atalhos:</span>
                      {SMTP_PRESETS.map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() =>
                            setSmtp((prev) => ({
                              ...prev,
                              smtpHost: p.host,
                              smtpPort: p.port,
                              security: p.security,
                            }))
                          }
                          className="rounded border border-line bg-surface px-2 py-0.5 text-[11px] text-ink hover:border-hanko hover:text-hanko"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="block text-[11px] font-medium text-ink-secondary">
                          E-mail do Kindle (@kindle.com)
                        </span>
                        <input
                          type="email"
                          value={smtp.kindleEmail}
                          onChange={(e) => setSmtp((p) => ({ ...p, kindleEmail: e.target.value }))}
                          placeholder="seu-nome@kindle.com"
                          className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-hanko focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="block text-[11px] font-medium text-ink-secondary">
                          E-mail remetente (aprovado na Amazon)
                        </span>
                        <input
                          type="email"
                          value={smtp.fromEmail}
                          onChange={(e) => setSmtp((p) => ({ ...p, fromEmail: e.target.value }))}
                          placeholder="voce@gmail.com"
                          className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-hanko focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="block text-[11px] font-medium text-ink-secondary">
                          Servidor SMTP
                        </span>
                        <input
                          type="text"
                          value={smtp.smtpHost}
                          onChange={(e) => setSmtp((p) => ({ ...p, smtpHost: e.target.value }))}
                          placeholder="smtp.gmail.com"
                          className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-hanko focus:outline-none"
                        />
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="block text-[11px] font-medium text-ink-secondary">
                            Porta
                          </span>
                          <input
                            type="number"
                            value={smtp.smtpPort}
                            onChange={(e) =>
                              setSmtp((p) => ({ ...p, smtpPort: Number(e.target.value) || 587 }))
                            }
                            className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-hanko focus:outline-none"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="block text-[11px] font-medium text-ink-secondary">
                            Segurança
                          </span>
                          <select
                            value={smtp.security}
                            onChange={(e) =>
                              setSmtp((p) => ({
                                ...p,
                                security: e.target.value as 'starttls' | 'tls' | 'none',
                              }))
                            }
                            className="w-full rounded border border-line bg-surface px-2 py-1.5 text-xs text-ink focus:border-hanko focus:outline-none"
                          >
                            <option value="starttls">STARTTLS</option>
                            <option value="tls">TLS (SSL)</option>
                          </select>
                        </label>
                      </div>
                      <label className="space-y-1">
                        <span className="block text-[11px] font-medium text-ink-secondary">
                          Usuário SMTP (opcional)
                        </span>
                        <input
                          type="text"
                          value={smtp.smtpUser}
                          onChange={(e) => setSmtp((p) => ({ ...p, smtpUser: e.target.value }))}
                          placeholder="padrão: e-mail remetente"
                          className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-hanko focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="flex items-center justify-between text-[11px] font-medium text-ink-secondary">
                          <span>Senha de App SMTP</span>
                          {passwordConfigured && (
                            <span className="text-[10px] text-emerald-700">salva</span>
                          )}
                        </span>
                        <input
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder={
                            passwordConfigured ? '•••••• (deixe vazio p/ manter)' : 'cole a senha de app'
                          }
                          className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-hanko focus:outline-none"
                        />
                      </label>
                      <label className="space-y-1 sm:col-span-2">
                        <span className="block text-[11px] font-medium text-ink-secondary">
                          Limite por arquivo antes do envio (MB)
                        </span>
                        <input
                          type="number"
                          min={5}
                          max={200}
                          value={smtp.maxFileMB}
                          onChange={(e) =>
                            setSmtp((p) => ({ ...p, maxFileMB: Number(e.target.value) || 18 }))
                          }
                          className="w-28 rounded border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-hanko focus:outline-none"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={handleSaveSmtp}
                        disabled={savingSmtp}
                      >
                        {savingSmtp && <Loader2 size={12} className="animate-spin" />}
                        Salvar SMTP
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={handleTestSmtp}
                        disabled={testingSmtp}
                      >
                        {testingSmtp && <Loader2 size={12} className="animate-spin" />}
                        Testar conexão
                      </Button>
                    </div>

                    {smtpMsg && (
                      <p
                        className={`text-[11px] ${
                          smtpMsg.ok ? 'text-emerald-700' : 'text-hanko'
                        }`}
                      >
                        {smtpMsg.text}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {oversizedCount > 0 && (
                <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-ink">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-700" />
                  <div className="space-y-1">
                    <p>
                      <strong>{oversizedCount}</strong> arquivo(s) ultrapassam{' '}
                      <strong>{smtp.maxFileMB} MB</strong> (limite típico do e-mail após Base64).
                    </p>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={optimizeOversized}
                        onChange={(e) => setOptimizeOversized(e.target.checked)}
                        className="accent-hanko"
                      />
                      <span>
                        Otimizar automaticamente para caber no e-mail (escala de cinza adaptativa,
                        capa colorida)
                      </span>
                    </label>
                  </div>
                </div>
              )}

              {remoteProgress && (
                <div className="space-y-1.5 rounded-md border border-line bg-surface p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-ink">
                      {sendingRemote
                        ? `Enviando ${remoteProgress.done + 1} de ${remoteProgress.total}...`
                        : `Concluído: ${remoteProgress.done} de ${remoteProgress.total}`}
                    </span>
                    <span className="tabular-nums text-[11px] font-semibold text-hanko">
                      {Math.round(
                        (remoteProgress.done / Math.max(remoteProgress.total, 1)) * 100,
                      )}
                      %
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-sunk">
                    <div
                      className="h-full rounded-full bg-hanko transition-all duration-300"
                      style={{
                        width: `${Math.round(
                          (remoteProgress.done / Math.max(remoteProgress.total, 1)) * 100,
                        )}%`,
                      }}
                    />
                  </div>
                  {remoteProgress.currentFile && (
                    <p className="truncate text-[11px] text-ink-muted">
                      Arquivo atual: {remoteProgress.currentFile}
                    </p>
                  )}
                </div>
              )}

              {remoteResults && remoteResults.length > 0 && (
                <div className="space-y-1.5 rounded-md border border-line bg-surface p-3 text-xs">
                  <p className="font-semibold text-ink">Resultado do envio</p>
                  {remoteResults.map((r) => (
                    <div
                      key={r.filePath}
                      className="flex items-start justify-between gap-2 rounded border border-line/70 bg-paper px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink">{r.fileName}</p>
                        {r.error && <p className="text-[11px] text-hanko">{r.error}</p>}
                        {r.optimized && r.status === 'sent' && (
                          <p className="text-[11px] text-ink-muted">
                            Otimizado de {formatMB(r.sizeBytes)} para {formatMB(r.sentBytes ?? r.sizeBytes)}
                          </p>
                        )}
                      </div>
                      <span
                        className={`flex shrink-0 items-center gap-1 text-[11px] font-semibold ${
                          r.status === 'sent' ? 'text-emerald-700' : 'text-hanko'
                        }`}
                      >
                        {r.status === 'sent' ? (
                          <>
                            <CheckCircle2 size={13} /> Enviado
                          </>
                        ) : (
                          <>
                            <XCircle size={13} />{' '}
                            {r.status === 'skipped_too_large' ? 'Muito grande' : 'Erro'}
                          </>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* WEB TAB (up to 200 MB, lossless) */}
          {tab === 'web' && (
            <div className="space-y-3">
              <div className="space-y-2 rounded-md border border-line bg-surface p-4 text-xs">
                <p className="font-semibold text-ink">
                  Send to Kindle Web — qualidade 100% original (até 200 MB por arquivo)
                </p>
                <p className="leading-relaxed text-ink-secondary">
                  A Amazon não oferece API pública para o envio de arquivos grandes via web, então o
                  melhor caminho sem perda de qualidade é arrastar os arquivos direto para a página
                  oficial:
                </p>
                <ol className="list-decimal space-y-1 pl-5 text-ink-secondary">
                  <li>
                    Clique em <strong className="text-ink">Mostrar pasta dos arquivos</strong> para
                    abrir o Finder / Explorer já com os EPUBs selecionados.
                  </li>
                  <li>
                    Clique em <strong className="text-ink">Abrir Send to Kindle Web</strong>{' '}
                    (<code>amazon.com/sendtokindle</code>).
                  </li>
                  <li>Arraste os arquivos desejados da pasta para a janela do navegador.</li>
                </ol>

                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const first = files.find((f) => selected.has(f.path)) ?? files[0]
                      if (first) void handleReveal(first.path)
                    }}
                    disabled={files.length === 0 || revealingPath !== null}
                  >
                    <FolderOpen size={13} />
                    Mostrar pasta dos arquivos
                  </Button>
                  <a
                    href="https://www.amazon.com/sendtokindle"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-md bg-hanko px-3 py-1.5 text-xs font-semibold text-paper transition-opacity hover:opacity-90"
                  >
                    <ExternalLink size={13} />
                    Abrir Send to Kindle Web
                  </a>
                </div>
              </div>

              {files.length > 0 && (
                <div className="space-y-1.5 rounded-md border border-line bg-surface p-3 text-xs">
                  <p className="font-semibold text-ink">Acesso rápido aos arquivos</p>
                  <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                    {files.map((f) => {
                      const over200 = f.sizeBytes > 200 * 1024 * 1024
                      return (
                        <div
                          key={f.path}
                          className="flex items-center justify-between gap-2 rounded border border-line/70 bg-paper px-2.5 py-1.5"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-ink">{f.name}</p>
                            <p
                              className={`text-[11px] tabular-nums ${
                                over200 ? 'font-semibold text-hanko' : 'text-emerald-700'
                              }`}
                            >
                              {formatMB(f.sizeBytes)} ·{' '}
                              {over200 ? 'Acima de 200 MB (use USB)' : 'OK para Send to Kindle Web'}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleReveal(f.path)}
                            disabled={revealingPath === f.path}
                            className="flex shrink-0 items-center gap-1 rounded border border-line bg-surface px-2 py-1 text-[11px] font-medium text-ink hover:border-hanko hover:text-hanko"
                          >
                            <FolderOpen size={12} />
                            Mostrar
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* USB TAB */}
          {tab === 'usb' && (
            <div className="space-y-3">
              {/* Tutorial */}
              <div className="overflow-hidden rounded-md border border-line bg-surface">
                <button
                  type="button"
                  onClick={() => setShowUsbTutorial((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-ink hover:bg-sunk/60"
                >
                  <span className="flex items-center gap-1.5">
                    <HelpCircle size={14} className="text-hanko" />
                    Tutorial: como enviar via cabo USB (Calibre, KOReader e MTP)
                  </span>
                  {showUsbTutorial ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {showUsbTutorial && (
                  <ol className="list-decimal space-y-1.5 border-t border-line bg-paper px-7 py-3 text-xs leading-relaxed text-ink-secondary">
                    <li>
                      <strong className="text-ink">Não precisa configurar nada na conta Amazon.</strong> Conecte
                      o Kindle ao computador usando um cabo USB de dados.
                    </li>
                    <li>
                      <strong className="text-ink">Kindle padrão não lê EPUB via cabo:</strong> selecione{' '}
                      <em>Converter p/ Kindle nativo (AZW3/MOBI)</em> e tenha o{' '}
                      <strong className="text-ink">Calibre</strong> ou <strong className="text-ink">KCC</strong>{' '}
                      instalado no PC.
                    </li>
                    <li>
                      <strong className="text-ink">Se você usa KOReader:</strong> escolha{' '}
                      <em>Copiar EPUB direto</em> — não precisa converter.
                    </li>
                    <li>
                      <strong className="text-ink">Modelos novos (2024+ / MTP):</strong> Kindles mais recentes
                      usam protocolo MTP e podem não aparecer automaticamente em <code>/Volumes</code> no macOS.
                      Use a opção <em>Pasta manual</em> se necessário, ou prefira o envio <em>Remoto (E-mail)</em>.
                    </li>
                  </ol>
                )}
              </div>

              {/* Device status */}
              <div className="space-y-2 rounded-md border border-line bg-surface p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink">Dispositivo detectado</span>
                  <button
                    type="button"
                    onClick={refreshUsb}
                    disabled={loadingUsb}
                    className="flex items-center gap-1 text-[11px] font-medium text-ink-muted hover:text-ink"
                  >
                    <RefreshCw size={12} className={loadingUsb ? 'animate-spin' : ''} />
                    Atualizar
                  </button>
                </div>

                {devices.length > 0 ? (
                  <div className="space-y-1.5">
                    {devices.map((d) => (
                      <label
                        key={d.mountPath}
                        className={`flex cursor-pointer items-center justify-between gap-2 rounded border px-2.5 py-2 ${
                          selectedMount === d.mountPath
                            ? 'border-hanko bg-hanko-soft/60'
                            : 'border-line bg-paper'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="kindle-mount"
                            checked={selectedMount === d.mountPath}
                            onChange={() => setSelectedMount(d.mountPath)}
                            className="accent-hanko"
                          />
                          <div>
                            <p className="font-semibold text-ink">
                              {d.name}{' '}
                              <span className="font-normal text-ink-muted">
                                ({d.transport === 'manual' ? 'pasta manual' : d.transport === 'mtp' ? 'MTP via Calibre' : 'USB'})
                              </span>
                            </p>
                            <p className="text-[11px] text-ink-muted">{d.mountPath}</p>
                          </div>
                        </div>
                        {d.totalBytes > 0 && (
                          <span className="shrink-0 tabular-nums text-[11px] text-emerald-700">
                            {formatGB(d.freeBytes)} livres
                          </span>
                        )}
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="text-ink-muted">
                    Nenhum Kindle detectado automaticamente. Conecte o cabo USB e clique em{' '}
                    <strong>Atualizar</strong>, ou informe uma pasta manualmente abaixo.
                  </p>
                )}

                <label className="block space-y-1 pt-1">
                  <span className="block text-[11px] font-medium text-ink-secondary">
                    Pasta manual do Kindle (opcional)
                  </span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={usbCfg.customMount}
                      onChange={(e) => setUsbCfg((p) => ({ ...p, customMount: e.target.value }))}
                      placeholder="/Volumes/Kindle ou E:\"
                      className="flex-1 rounded border border-line bg-paper px-2.5 py-1.5 text-xs text-ink focus:border-hanko focus:outline-none"
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleSaveUsbConfig(usbCfg)}
                      disabled={savingUsb}
                    >
                      Salvar
                    </Button>
                  </div>
                </label>
              </div>

              {/* USB Options */}
              <div className="space-y-2.5 rounded-md border border-line bg-surface p-3 text-xs">
                <p className="font-semibold text-ink">Modo de transferência</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => void handleSaveUsbConfig({ ...usbCfg, mode: 'convert' })}
                    className={`rounded border px-3 py-2 text-left transition-colors ${
                      usbCfg.mode === 'convert'
                        ? 'border-hanko bg-hanko-soft text-ink'
                        : 'border-line bg-paper text-ink-secondary hover:border-line-strong'
                    }`}
                  >
                    <p className="font-semibold">Converter p/ Kindle nativo</p>
                    <p className="text-[11px] text-ink-muted">AZW3/MOBI via Calibre ou KCC</p>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleSaveUsbConfig({ ...usbCfg, mode: 'raw_epub', outputFormat: 'epub' })
                    }
                    className={`rounded border px-3 py-2 text-left transition-colors ${
                      usbCfg.mode === 'raw_epub'
                        ? 'border-hanko bg-hanko-soft text-ink'
                        : 'border-line bg-paper text-ink-secondary hover:border-line-strong'
                    }`}
                  >
                    <p className="font-semibold">Copiar EPUB direto</p>
                    <p className="text-[11px] text-ink-muted">Apenas para quem usa KOReader</p>
                  </button>
                </div>

                {usbCfg.mode === 'convert' && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="block text-[11px] font-medium text-ink-secondary">
                        Conversor
                      </span>
                      <select
                        value={usbCfg.converter}
                        onChange={(e) =>
                          void handleSaveUsbConfig({
                            ...usbCfg,
                            converter: e.target.value as 'calibre' | 'kcc',
                          })
                        }
                        className="w-full rounded border border-line bg-paper px-2 py-1.5 text-xs text-ink"
                      >
                        {converters.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} {c.available ? '✓' : '(não encontrado)'}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="block text-[11px] font-medium text-ink-secondary">
                        Formato de saída
                      </span>
                      <select
                        value={usbCfg.outputFormat === 'epub' ? 'azw3' : usbCfg.outputFormat}
                        onChange={(e) =>
                          void handleSaveUsbConfig({
                            ...usbCfg,
                            outputFormat: e.target.value as 'azw3' | 'mobi',
                          })
                        }
                        className="w-full rounded border border-line bg-paper px-2 py-1.5 text-xs text-ink"
                      >
                        <option value="azw3">AZW3 (recomendado)</option>
                        <option value="mobi">MOBI</option>
                      </select>
                    </label>
                    {activeConverter && !activeConverter.available && (
                      <p className="sm:col-span-2 text-[11px] text-hanko">
                        {activeConverter.name} não foi encontrado no sistema. Instale-o ou troque para{' '}
                        <strong>Copiar EPUB direto (KOReader)</strong>.
                      </p>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="flex items-center gap-2">
                    <span className="text-[11px] text-ink-secondary">Organização:</span>
                    <select
                      value={usbCfg.folderLayout}
                      onChange={(e) =>
                        void handleSaveUsbConfig({
                          ...usbCfg,
                          folderLayout: e.target.value as 'author_work' | 'flat',
                        })
                      }
                      className="rounded border border-line bg-paper px-2 py-1 text-[11px] text-ink"
                    >
                      <option value="author_work">documents/Autor/Obra</option>
                      <option value="flat">documents/ (raiz)</option>
                    </select>
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={usbCfg.overwrite}
                      onChange={(e) =>
                        void handleSaveUsbConfig({ ...usbCfg, overwrite: e.target.checked })
                      }
                      className="accent-hanko"
                    />
                    Substituir se já existir
                  </label>
                </div>

                {usbMsg && (
                  <p className={`text-[11px] ${usbMsg.ok ? 'text-emerald-700' : 'text-hanko'}`}>
                    {usbMsg.text}
                  </p>
                )}
              </div>

              {usbProgress && (
                <div className="space-y-1.5 rounded-md border border-line bg-surface p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-ink">
                      {sendingUsb
                        ? `Transferindo ${usbProgress.done + 1} de ${usbProgress.total}...`
                        : `Concluído: ${usbProgress.done} de ${usbProgress.total}`}
                    </span>
                    <span className="tabular-nums text-[11px] font-semibold text-hanko">
                      {Math.round((usbProgress.done / Math.max(usbProgress.total, 1)) * 100)}%
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-sunk">
                    <div
                      className="h-full rounded-full bg-hanko transition-all duration-300"
                      style={{
                        width: `${Math.round(
                          (usbProgress.done / Math.max(usbProgress.total, 1)) * 100,
                        )}%`,
                      }}
                    />
                  </div>
                  {usbProgress.currentFile && (
                    <p className="truncate text-[11px] text-ink-muted">
                      Arquivo atual: {usbProgress.currentFile}
                    </p>
                  )}
                </div>
              )}

              {usbResults && usbResults.length > 0 && (
                <div className="space-y-1.5 rounded-md border border-line bg-surface p-3 text-xs">
                  <p className="font-semibold text-ink">Resultado da transferência</p>
                  {usbResults.map((r) => (
                    <div
                      key={r.sourcePath}
                      className="flex items-start justify-between gap-2 rounded border border-line/70 bg-paper px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink">{r.fileName}</p>
                        {r.error && <p className="text-[11px] text-hanko">{r.error}</p>}
                      </div>
                      <span
                        className={`flex shrink-0 items-center gap-1 text-[11px] font-semibold ${
                          r.status === 'copied' || r.status === 'converted_and_copied'
                            ? 'text-emerald-700'
                            : r.status === 'skipped_exists'
                              ? 'text-amber-700'
                              : 'text-hanko'
                        }`}
                      >
                        {r.status === 'converted_and_copied'
                          ? 'Convertido e copiado'
                          : r.status === 'copied'
                            ? 'Copiado'
                            : r.status === 'skipped_exists'
                              ? 'Já existe'
                              : 'Erro'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-5 py-3">
          <div className="min-w-0 flex-1">
            {activeDisabledReason && !sendingUsb && !sendingRemote && (
              <p
                className="flex items-center gap-1.5 text-[11px] text-hanko"
                role="status"
              >
                <AlertTriangle size={12} className="shrink-0" aria-hidden="true" />
                <span className="truncate" title={activeDisabledReason}>
                  {activeDisabledReason}
                </span>
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              Fechar
            </Button>
            {tab === 'remote' ? (
              <span
                className="inline-flex"
                title={remoteDisabledReason ?? undefined}
              >
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleSendRemote}
                  disabled={sendingRemote || selected.size === 0}
                >
                  {sendingRemote ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Send size={13} />
                  )}
                  {sendingRemote && remoteProgress
                    ? `Enviando ${Math.min(remoteProgress.done + 1, remoteProgress.total)}/${remoteProgress.total}...`
                    : `Enviar ${selected.size} arquivo(s)`}
                </Button>
              </span>
            ) : tab === 'web' ? (
              <a
                href="https://www.amazon.com/sendtokindle"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md bg-hanko px-3 py-1.5 text-xs font-semibold text-paper transition-opacity hover:opacity-90"
              >
                <ExternalLink size={13} />
                Abrir Send to Kindle Web
              </a>
            ) : (
              <span
                className="inline-flex"
                title={usbDisabledReason ?? undefined}
              >
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleSendUsb}
                  disabled={sendingUsb || selected.size === 0 || devices.length === 0}
                >
                  {sendingUsb ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Usb size={13} />
                  )}
                  {sendingUsb && usbProgress
                    ? `Transferindo ${Math.min(usbProgress.done + 1, usbProgress.total)}/${usbProgress.total}...`
                    : `Transferir ${selected.size} arquivo(s)`}
                </Button>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
