package usecase

import (
	"context"
	"fmt"
	"math/rand"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"manga-to-epub/internal/domain"
)

// PageSaver persists a single chapter page to storage.
type PageSaver interface {
	SavePage(manga, volume, chapter, name string, data []byte) error
}

// JobRepo persists jobs (the history) so they survive restarting the app.
// All methods are optional in tests (nil repo = in-memory only).
type JobRepo interface {
	SaveJob(job domain.Job) error
	DeleteJob(id string) error
	LoadJobs() ([]domain.Job, error)
}

// VolumeReq is one volume of a download request (cover já convertida para JPEG).
type VolumeReq struct {
	Name     string
	Cover    []byte
	Chapters []domain.Chapter
}

// DownloadRequest describes a batch download; modo simples = 1 volume sem nome.
type DownloadRequest struct {
	Source        string
	Slug          string
	Title         string
	Order         string
	Volumes       []VolumeReq
	EpubMode      domain.EpubMode
	EpubDirection domain.EpubDirection
	ExportFormat  domain.ExportFormat
	Metadata      *domain.Manga
}

// queuedJob represents a job waiting for the active job to finish.
type queuedJob struct {
	id     string
	src    domain.Source
	job    *domain.Job
	ctx    context.Context
	paused *atomic.Bool
}

// Downloader runs batch chapter downloads as background jobs and emits progress.
// Jobs are executed strictly one at a time in a FIFO waiting queue to avoid
// concurrent downloads across works.
type Downloader struct {
	reg   SourceRegistry
	store PageSaver
	bus   *EventBus

	repo        JobRepo              // nil = histórico só em memória
	epubGen     *EpubGenerator       // nil = sem geração automática de EPUB
	buildQueue  *BuildQueue          // nil = executa montagem em goroutine isolada
	now         func() time.Time     // injetável para testes
	delay       func() time.Duration // espera entre capítulos no modo sequencial (5s padrão)
	volumeDelay time.Duration        // espera entre volumes consecutivos (15s padrão)
	retention   time.Duration        // poda jobs finalizados mais velhos (0 = nunca)
	lastVolDone time.Time            // instante em que o último volume terminou

	// slot limita o paralelismo de capítulos dentro de um volume.
	slot       chan struct{}
	maxWorkers int

	mu          sync.Mutex
	jobs        map[string]*domain.Job
	cancels     map[string]context.CancelFunc
	pauseFlags  map[string]*atomic.Bool
	activeJobID string
	jobQueue    []queuedJob
	seq         int
}

// Option configura um Downloader na construção.
type Option func(*Downloader)

// WithRepo liga o Downloader a um repositório persistente (histórico).
func WithRepo(r JobRepo) Option { return func(d *Downloader) { d.repo = r } }

// WithEpubGenerator liga o Downloader ao gerador de EPUB automático pós-download.
func WithEpubGenerator(g *EpubGenerator) Option { return func(d *Downloader) { d.epubGen = g } }

// WithBuildQueue liga o Downloader à fila global de montagem em background,
// liberando o slot de download imediatamente enquanto o volume é empacotado.
func WithBuildQueue(q *BuildQueue) Option { return func(d *Downloader) { d.buildQueue = q } }

// WithClock injeta um relógio (testes).
func WithClock(fn func() time.Time) Option { return func(d *Downloader) { d.now = fn } }

// WithRetention poda automaticamente, no boot, jobs finalizados mais velhos que
// `d`. Zero desativa a poda (mantém o histórico para sempre).
func WithRetention(d time.Duration) Option {
	return func(dl *Downloader) { dl.retention = d }
}

// WithMaxWorkers define quantos capítulos podem ser baixados em paralelo.
func WithMaxWorkers(n int) Option {
	return func(d *Downloader) {
		if n > 0 {
			d.maxWorkers = n
		}
	}
}

// WithVolumeDelay define a espera entre volumes consecutivos.
func WithVolumeDelay(d time.Duration) Option {
	return func(dl *Downloader) {
		if d >= 0 {
			dl.volumeDelay = d
		}
	}
}

// WithChapterDelay adiciona uma espera (com jitter) entre capítulos, para ir
// mais devagar e reduzir o risco de disparar o rate-limit do site.
func WithChapterDelay(base time.Duration) Option {
	return func(d *Downloader) {
		if base <= 0 {
			return
		}
		d.delay = func() time.Duration {
			return base + time.Duration(rand.Int63n(int64(base/2)+1))
		}
	}
}

// NewDownloader builds a Downloader. Extra behaviour (persistence,
// throttle) é ligada via Option.
func NewDownloader(reg SourceRegistry, store PageSaver, bus *EventBus, opts ...Option) *Downloader {
	d := &Downloader{
		reg:         reg,
		store:       store,
		bus:         bus,
		now:         time.Now,
		delay:       func() time.Duration { return 0 },
		volumeDelay: 0,
		maxWorkers:  3,
		jobs:        map[string]*domain.Job{},
		cancels:     map[string]context.CancelFunc{},
		pauseFlags:  map[string]*atomic.Bool{},
	}
	for _, o := range opts {
		o(d)
	}
	d.slot = make(chan struct{}, d.maxWorkers)
	d.loadHistory()
	return d
}

// loadHistory restaura os jobs persistidos. Jobs que estavam "rodando" quando o
// app fechou são rebaixados para failed (não há goroutine viva), deixando claro
// no histórico o que ficou pela metade para o usuário refazer.
func (d *Downloader) loadHistory() {
	if d.repo == nil {
		return
	}
	jobs, err := d.repo.LoadJobs()
	if err != nil {
		return
	}
	var cutoff time.Time
	if d.retention > 0 {
		cutoff = d.now().Add(-d.retention)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for i := range jobs {
		j := jobs[i]
		normalizeInterrupted(&j)
		// poda jobs antigos: some do histórico (os arquivos no disco ficam)
		if !cutoff.IsZero() && !j.CreatedAt.IsZero() && j.CreatedAt.Before(cutoff) {
			if d.repo != nil {
				_ = d.repo.DeleteJob(j.ID)
			}
			if n := seqOf(j.ID); n > d.seq {
				d.seq = n // ainda avança o seq para não reusar ids
			}
			continue
		}
		d.jobs[j.ID] = &j
		if n := seqOf(j.ID); n > d.seq {
			d.seq = n
		}
	}
}

// ClearHistory remove do histórico todos os jobs já finalizados
// (concluídos/falhos/cancelados), preservando os que estão rodando, na fila ou pausados.
// Os arquivos já baixados no disco não são tocados. Devolve quantos removeu.
func (d *Downloader) ClearHistory() int {
	d.mu.Lock()
	var ids []string
	for id, j := range d.jobs {
		if j.Status == domain.StatusRunning || j.Status == domain.StatusQueued || j.Status == domain.StatusPaused {
			continue
		}
		ids = append(ids, id)
	}
	for _, id := range ids {
		delete(d.jobs, id)
		delete(d.cancels, id)
		delete(d.pauseFlags, id)
	}
	d.mu.Unlock()
	if d.repo != nil {
		for _, id := range ids {
			_ = d.repo.DeleteJob(id)
		}
	}
	return len(ids)
}

// normalizeInterrupted rebaixa estados "vivos" que não sobrevivem ao restart.
func normalizeInterrupted(j *domain.Job) {
	for i := range j.Tasks {
		if j.Tasks[i].Status == domain.StatusRunning || j.Tasks[i].Status == domain.StatusQueued {
			j.Tasks[i].Status = domain.StatusFailed
			if j.Tasks[i].Error == "" {
				j.Tasks[i].Error = "interrompido ao fechar o app — refaça este capítulo"
			}
		}
	}
	if j.Status == domain.StatusRunning || j.Status == domain.StatusQueued {
		j.Status = domain.StatusFailed
	}
}

// seqOf extrai N de um id "job-N" (0 se não casar).
func seqOf(id string) int {
	if n, err := strconv.Atoi(strings.TrimPrefix(id, "job-")); err == nil {
		return n
	}
	return 0
}

// Enqueue registers a job and starts running it in the background.
func (d *Downloader) Enqueue(req DownloadRequest) (string, error) {
	src, err := d.reg.Get(req.Source)
	if err != nil {
		return "", err
	}
	d.mu.Lock()
	d.seq++
	id := "job-" + strconv.Itoa(d.seq)
	var tasks []domain.ChapterTask
	for _, v := range req.Volumes {
		for j, ch := range v.Chapters {
			t := domain.ChapterTask{Chapter: ch, Volume: v.Name, Status: domain.StatusQueued}
			if j == 0 {
				t.Cover = v.Cover // capa só no 1º capítulo do volume
			}
			tasks = append(tasks, t)
		}
	}
	job := &domain.Job{
		ID: id, Source: req.Source, Slug: req.Slug, Title: req.Title,
		Status: domain.StatusQueued, Tasks: tasks, TotalChapters: len(tasks),
		CreatedAt:     d.now(),
		EpubMode:      req.EpubMode,
		EpubDirection: req.EpubDirection,
		ExportFormat:  domain.NormalizeExportFormat(req.ExportFormat),
		Metadata:      req.Metadata,
	}
	d.jobs[id] = job
	ctx, cancel := context.WithCancel(context.Background())
	paused := &atomic.Bool{}
	d.cancels[id] = cancel
	d.pauseFlags[id] = paused
	startNow := d.scheduleJobLocked(ctx, src, job, paused)
	d.mu.Unlock()

	d.persist(id)
	if startNow {
		go d.run(ctx, src, job, paused)
	}
	return id, nil
}

// RetryFilter restringe quais capítulos não-concluídos de um job serão
// refeitos. Campos zerados = sem filtro (refaz tudo que falta).
type RetryFilter struct {
	// ByVolume liga o filtro por volume; Volume é o nome exato (pode ser "" no
	// modo simples, por isso o bool separado para distinguir "sem filtro").
	ByVolume bool
	Volume   string
	// ChapterID, quando não vazio, restringe a um único capítulo.
	ChapterID string
	// IncludeCompleted também refaz capítulos já concluídos (para re-baixar
	// arquivos que sumiram da pasta). Sem ele, capítulos concluídos são pulados.
	IncludeCompleted bool
}

// Retry refaz os capítulos ainda não concluídos de um job (fila, falhos,
// cancelados) NO PRÓPRIO JOB — reseta os capítulos-alvo para a fila e religa o
// worker do mesmo container, em vez de criar um job novo. O filtro permite
// refazer só um volume ou só um capítulo. Só é chamado com o job já parado (a UI
// esconde "Refazer" enquanto ele roda), então o run() anterior já encerrou.
// Devolve o próprio id do job.
func (d *Downloader) Retry(id string, f RetryFilter) (string, error) {
	j, err := d.Get(id)
	if err != nil {
		return "", err
	}
	src, err := d.reg.Get(j.Source)
	if err != nil {
		return "", err
	}
	d.mu.Lock()
	job, ok := d.jobs[id]
	if !ok {
		d.mu.Unlock()
		return "", domain.ErrJobNotFound
	}
	matched := 0
	for i := range job.Tasks {
		t := &job.Tasks[i]
		if t.Status == domain.StatusCompleted && !f.IncludeCompleted {
			continue
		}
		if f.ByVolume && t.Volume != f.Volume {
			continue
		}
		if f.ChapterID != "" && t.Chapter.ID != f.ChapterID {
			continue
		}
		t.Status = domain.StatusQueued
		t.Error = ""
		t.Page = 0
		t.TotalPages = 0
		matched++
	}
	if matched == 0 {
		d.mu.Unlock()
		return "", domain.ErrNothingToRetry
	}
	// recomputa o contador de concluídos (os resetados deixaram de contar)
	completed := 0
	for i := range job.Tasks {
		if job.Tasks[i].Status == domain.StatusCompleted {
			completed++
		}
	}
	job.CompletedChapters = completed
	job.Status = domain.StatusQueued
	// encerra um ctx anterior (no-op se o run() já terminou) e enfileira um novo run
	if cancel := d.cancels[id]; cancel != nil {
		cancel()
	}
	d.removeFromQueueLocked(id)
	ctx, cancel := context.WithCancel(context.Background())
	paused := &atomic.Bool{}
	d.cancels[id] = cancel
	d.pauseFlags[id] = paused
	startNow := d.scheduleJobLocked(ctx, src, job, paused)
	d.mu.Unlock()

	d.persist(id)
	if startNow {
		go d.run(ctx, src, job, paused)
	}
	return id, nil
}

// scheduleJobLocked inicia o job imediatamente se não houver outro em execução;
// caso contrário, adiciona ao fim da fila de espera FIFO.
// Deve ser chamado com d.mu travado.
func (d *Downloader) scheduleJobLocked(ctx context.Context, src domain.Source, job *domain.Job, paused *atomic.Bool) bool {
	if d.activeJobID == "" {
		d.activeJobID = job.ID
		return true
	}
	d.jobQueue = append(d.jobQueue, queuedJob{
		id:     job.ID,
		src:    src,
		job:    job,
		ctx:    ctx,
		paused: paused,
	})
	return false
}

// removeFromQueueLocked remove o job da fila de espera se ele ainda não iniciou.
// Deve ser chamado com d.mu travado.
func (d *Downloader) removeFromQueueLocked(id string) bool {
	for i, q := range d.jobQueue {
		if q.id == id {
			d.jobQueue = append(d.jobQueue[:i], d.jobQueue[i+1:]...)
			return true
		}
	}
	return false
}

// finishAndStartNext libera o slot de obra ativa e inicia o próximo job válido
// da fila de espera FIFO.
func (d *Downloader) finishAndStartNext(finishedID string) {
	d.mu.Lock()
	if d.activeJobID != finishedID {
		d.mu.Unlock()
		return
	}
	d.activeJobID = ""
	for len(d.jobQueue) > 0 {
		next := d.jobQueue[0]
		d.jobQueue = d.jobQueue[1:]
		if _, exists := d.jobs[next.id]; !exists {
			continue
		}
		if next.ctx.Err() != nil {
			continue
		}
		d.activeJobID = next.id
		d.mu.Unlock()
		go d.run(next.ctx, next.src, next.job, next.paused)
		return
	}
	d.mu.Unlock()
}

// Remove tira um job do histórico (cancelando-o antes, se estiver rodando ou na fila).
func (d *Downloader) Remove(id string) error {
	d.mu.Lock()
	if _, ok := d.jobs[id]; !ok {
		d.mu.Unlock()
		return domain.ErrJobNotFound
	}
	if cancel := d.cancels[id]; cancel != nil {
		cancel()
	}
	d.removeFromQueueLocked(id)
	delete(d.jobs, id)
	delete(d.cancels, id)
	delete(d.pauseFlags, id)
	d.mu.Unlock()
	if d.repo != nil {
		_ = d.repo.DeleteJob(id)
	}
	return nil
}

// maxBlockWaits limita quantas vezes um job espera a liberação do site antes de
// desistir e marcar falha. Evita um job eternamente preso se o bloqueio nunca sai.
const maxBlockWaits = 12

// maxChapterRetries define quantas vezes um capítulo com erro volta para a fila
// antes de ser marcado como falha definitiva (2 retries = até 3 tentativas).
const maxChapterRetries = 2

func (d *Downloader) run(ctx context.Context, src domain.Source, job *domain.Job, paused *atomic.Bool) {
	defer d.finishAndStartNext(job.ID)
	d.setJobStatus(job.ID, domain.StatusRunning)

	stopStatus := func() domain.JobStatus {
		if paused != nil && paused.Load() {
			return domain.StatusPaused
		}
		return domain.StatusCanceled
	}

	// Agrupa os índices pendentes por volume mantendo a ordem original.
	type volGroup struct {
		volume  string
		indices []int
	}
	var groups []volGroup
	groupIdx := map[string]int{}
	for i := 0; i < len(job.Tasks); i++ {
		if job.Tasks[i].Status == domain.StatusCompleted {
			continue
		}
		v := job.Tasks[i].Volume
		if gi, ok := groupIdx[v]; ok {
			groups[gi].indices = append(groups[gi].indices, i)
		} else {
			groupIdx[v] = len(groups)
			groups = append(groups, volGroup{volume: v, indices: []int{i}})
		}
	}

	// Baixa até d.maxWorkers (3) capítulos em paralelo tanto dentro de volumes
	// quanto fora de volumes.
	failed := false

	var (
		deferredMu sync.Mutex
		deferred   []int
	)

	retryDelayFor := func(err error) time.Duration {
		if err != nil && strings.Contains(err.Error(), "429") {
			return 30 * time.Second
		}
		return 20 * time.Second
	}

	runWithRetry := func(i int, allowDefer bool) bool {
		for attempt := 0; attempt <= maxChapterRetries; attempt++ {
			if ctx.Err() != nil {
				d.setTaskStatus(job.ID, i, stopStatus(), "")
				d.persist(job.ID)
				return false
			}
			if !d.acquire(ctx) {
				d.setTaskStatus(job.ID, i, stopStatus(), "")
				d.persist(job.ID)
				return false
			}
			err := d.runChapter(ctx, src, job, i)
			d.release()
			if err == nil {
				d.markChapterDone(job.ID, i)
				d.persist(job.ID)
				d.bus.Publish(domain.Event{Type: domain.EventChapterDone, JobID: job.ID,
					ChapterNumber: job.Tasks[i].Chapter.Number})
				return true
			}
			if ctx.Err() != nil {
				d.setTaskStatus(job.ID, i, stopStatus(), "")
				d.persist(job.ID)
				return false
			}
			wait := retryDelayFor(err)
			if attempt < maxChapterRetries && ctx.Err() == nil {
				// 429 → aguarda 30s; outros erros → aguarda 20s antes de tentar de novo.
				msg := fmt.Sprintf("erro na tentativa %d/%d — aguardando %ds para tentar de novo (%v)",
					attempt+1, maxChapterRetries+1, int(wait.Seconds()), err)
				fmt.Printf("[download] job=%s cap=%s retry: %s\n", job.ID, job.Tasks[i].Chapter.Number, msg)
				d.setTaskStatus(job.ID, i, domain.StatusQueued, msg)
				d.persist(job.ID)
				d.bus.Publish(domain.Event{Type: domain.EventChapterStart, JobID: job.ID,
					ChapterNumber: job.Tasks[i].Chapter.Number, Status: domain.StatusQueued, Message: msg})
				d.pause(ctx, wait)
				continue
			}
			if allowDefer && ctx.Err() == nil {
				// Após esgotar as 3 tentativas, move para a fila final de repescagem.
				msg := fmt.Sprintf("adiado para a fila final após %d tentativas (%v)", maxChapterRetries+1, err)
				fmt.Printf("[download] job=%s cap=%s deferred: %s\n", job.ID, job.Tasks[i].Chapter.Number, msg)
				d.setTaskStatus(job.ID, i, domain.StatusQueued, msg)
				d.persist(job.ID)
				deferredMu.Lock()
				deferred = append(deferred, i)
				deferredMu.Unlock()
				return true // será reavaliado na repescagem final
			}
			fmt.Printf("[download] job=%s cap=%s error: %v\n", job.ID, job.Tasks[i].Chapter.Number, err)
			d.setTaskStatus(job.ID, i, domain.StatusFailed, err.Error())
			d.persist(job.ID)
			d.bus.Publish(domain.Event{Type: domain.EventError, JobID: job.ID,
				ChapterNumber: job.Tasks[i].Chapter.Number, Message: err.Error()})
			return false
		}
		return false
	}

	for gi, grp := range groups {
		if ctx.Err() != nil {
			st := stopStatus()
			for _, i := range grp.indices {
				d.setTaskStatus(job.ID, i, st, "")
				d.persist(job.ID)
			}
			continue
		}

		// Respeita intervalo entre volumes se configurado.
		if grp.volume != "" && d.volumeDelay > 0 {
			if gi > 0 {
				d.pause(ctx, d.volumeDelay)
			} else {
				d.mu.Lock()
				wait := d.volumeDelay - d.now().Sub(d.lastVolDone)
				hasPrev := !d.lastVolDone.IsZero()
				d.mu.Unlock()
				if hasPrev && wait > 0 {
					d.pause(ctx, wait)
				}
			}
		}

		workers := d.maxWorkers
		if workers <= 0 {
			workers = 1
		}
		if len(grp.indices) < workers {
			workers = len(grp.indices)
		}
		ch := make(chan int, len(grp.indices))
		for _, idx := range grp.indices {
			ch <- idx
		}
		close(ch)

		var (
			wg     sync.WaitGroup
			failMu sync.Mutex
		)
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for i := range ch {
					if !runWithRetry(i, true) && ctx.Err() == nil {
						failMu.Lock()
						failed = true
						failMu.Unlock()
					}
				}
			}()
		}
		wg.Wait()

		if grp.volume != "" && ctx.Err() == nil {
			d.mu.Lock()
			d.lastVolDone = d.now()
			d.mu.Unlock()
		}
	}

	// Repescagem final: tenta novamente, um por um, todos os capítulos que falharam
	// nas 3 tentativas da fila principal.
	if len(deferred) > 0 && ctx.Err() == nil {
		fmt.Printf("[download] job=%s iniciando repescagem de %d capítulo(s) adiado(s)\n", job.ID, len(deferred))
		d.pause(ctx, 20*time.Second)
		for _, i := range deferred {
			if ctx.Err() != nil {
				d.setTaskStatus(job.ID, i, stopStatus(), "")
				d.persist(job.ID)
				continue
			}
			if !runWithRetry(i, false) && ctx.Err() == nil {
				failed = true
			}
		}
	}

	final := domain.StatusCompleted
	if ctx.Err() != nil {
		final = stopStatus()
	} else if failed {
		final = domain.StatusFailed
	}
	// Marca o download como concluído e libera imediatamente o slot para o próximo
	// job da fila; a montagem do EPUB/PDF segue em background sem travar novos downloads.
	d.setJobStatus(job.ID, final)
	d.persist(job.ID)
	d.bus.Publish(domain.Event{Type: domain.EventJobDone, JobID: job.ID, Status: final})
	if final == domain.StatusCompleted {
		d.scheduleBuild(job.ID)
	}
}

func (d *Downloader) scheduleBuild(jobID string) {
	if d.epubGen == nil {
		return
	}
	j, err := d.Get(jobID)
	if err != nil {
		return
	}
	if j.EpubMode == "" || j.EpubMode == domain.EpubModeNone {
		return
	}
	if d.buildQueue != nil {
		meta := domain.BuildJob{
			Kind:     "export",
			WorkName: j.Title,
			Format:   domain.NormalizeExportFormat(j.ExportFormat),
			Label:    fmt.Sprintf("Na fila para montar %s…", j.Title),
		}
		d.buildQueue.EnqueueCustom(meta, func(_ context.Context, onProgress func(domain.ExportProgress)) ([]string, []string, error) {
			files, err := d.maybeBuildEpub(jobID, onProgress)
			return files, nil, err
		})
		return
	}
	go d.maybeBuildEpub(jobID, nil)
}

func (d *Downloader) maybeBuildEpub(jobID string, onProgress func(domain.ExportProgress)) ([]string, error) {
	if d.epubGen == nil {
		return nil, nil
	}
	j, err := d.Get(jobID)
	if err != nil {
		return nil, err
	}
	mode := j.EpubMode
	if mode == "" || mode == domain.EpubModeNone {
		return nil, nil
	}
	dir := j.EpubDirection
	if dir != domain.EpubDirectionRTL {
		dir = domain.EpubDirectionLTR
	}
	format := domain.NormalizeExportFormat(j.ExportFormat)
	// If the job downloaded specific volumes, only export those volumes so
	// downloading Vol 2 doesn't unnecessarily rebuild Vol 1's EPUB/PDF.
	seenVol := map[string]bool{}
	var vols []string
	hasLoose := false
	for _, t := range j.Tasks {
		if t.Volume == "" {
			hasLoose = true
			continue
		}
		if !seenVol[t.Volume] {
			seenVol[t.Volume] = true
			vols = append(vols, t.Volume)
		}
	}
	totalUnits := len(vols)
	if hasLoose || len(vols) == 0 {
		totalUnits++
	}
	if totalUnits == 0 {
		totalUnits = 1
	}

	var (
		progressMu sync.Mutex
		lastPct    = -1
		lastPhase  string
		lastLabel  string
	)
	publishBuild := func(phase, label string, current, total, overallPct int) {
		if overallPct < 0 {
			overallPct = 0
		}
		if overallPct > 100 {
			overallPct = 100
		}
		progressMu.Lock()
		if overallPct == lastPct && phase == lastPhase && label == lastLabel {
			progressMu.Unlock()
			return
		}
		lastPct = overallPct
		lastPhase = phase
		lastLabel = label
		progressMu.Unlock()

		d.mu.Lock()
		if job := d.jobs[jobID]; job != nil {
			job.BuildPhase = phase
			job.BuildLabel = label
			job.BuildCurrent = current
			job.BuildTotal = total
			job.BuildPercent = overallPct
		}
		d.mu.Unlock()
		d.bus.Publish(domain.Event{
			Type:       domain.EventBuildProgress,
			JobID:      jobID,
			Status:     domain.StatusRunning,
			Phase:      phase,
			Percent:    overallPct,
			Page:       current,
			TotalPages: total,
			Message:    label,
		})
		if onProgress != nil {
			onProgress(domain.ExportProgress{
				Phase:   phase,
				Label:   label,
				Current: current,
				Total:   total,
				Percent: overallPct,
			})
		}
	}
	clearBuild := func() {
		d.mu.Lock()
		if job := d.jobs[jobID]; job != nil {
			job.BuildPhase = ""
			job.BuildLabel = ""
			job.BuildCurrent = 0
			job.BuildTotal = 0
			job.BuildPercent = 0
		}
		d.mu.Unlock()
	}
	defer clearBuild()

	reporter := newUnitProgressReporter(totalUnits, func(p domain.ExportProgress) {
		publishBuild(p.Phase, p.Label, p.Current, p.Total, p.Percent)
	})
	makeUnitProgress := func(idx int, prefix string) func(domain.ExportProgress) {
		return func(p domain.ExportProgress) {
			label := p.Label
			if prefix != "" && !strings.Contains(label, prefix) {
				label = prefix + " · " + label
			}
			reporter.report(idx, p.Phase, label, p.Current, p.Total, p.Percent)
		}
	}

	var allFiles []string
	var lastErr error
	if len(vols) > 0 {
		// Salva metadata.json uma única vez antes da montagem paralela dos volumes.
		if j.Metadata != nil {
			_ = d.epubGen.SaveMetadata(j.Title, *j.Metadata)
		}
		volFiles := make([][]string, len(vols))
		volErrs := make([]error, len(vols))
		workers := buildWorkers(len(vols))
		volCh := make(chan int, len(vols))
		for i := range vols {
			volCh <- i
		}
		close(volCh)

		var wg sync.WaitGroup
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for i := range volCh {
					v := vols[i]
					volFolder := d.epubGen.cleanName(j.Title + " " + v)
					reporter.report(i, "reading", fmt.Sprintf("Preparando montagem de %s…", v), i, totalUnits, 0)
					res, err := d.epubGen.ExportMangaWithMeta(j.Title, domain.EpubExportOptions{
						Mode:       mode,
						Direction:  dir,
						Format:     format,
						Volume:     volFolder,
						OnProgress: makeUnitProgress(i, v),
					}, nil)
					if err != nil {
						volErrs[i] = err
						continue
					}
					volFiles[i] = res.Files
					reporter.report(i, "reading", fmt.Sprintf("Montagem de %s concluída", v), 1, 1, 100)
					// Arquivo(s) gerado(s) com sucesso: apaga a pasta temporária de imagens deste volume.
					d.epubGen.CleanupTempVolume(j.Title, volFolder)
				}
			}()
		}
		wg.Wait()

		for i := range vols {
			if volErrs[i] != nil {
				lastErr = volErrs[i]
				continue
			}
			allFiles = append(allFiles, volFiles[i]...)
		}
	}
	if hasLoose || len(vols) == 0 {
		looseIdx := len(vols)
		reporter.report(looseIdx, "reading", "Preparando montagem…", looseIdx, totalUnits, 0)
		res, err := d.epubGen.ExportMangaWithMeta(j.Title, domain.EpubExportOptions{
			Mode:       mode,
			Direction:  dir,
			Format:     format,
			OnProgress: makeUnitProgress(looseIdx, ""),
		}, j.Metadata)
		if err != nil {
			lastErr = err
		} else {
			allFiles = append(allFiles, res.Files...)
			reporter.report(looseIdx, "reading", "Montagem concluída", 1, 1, 100)
			// Arquivo(s) gerado(s) com sucesso: apaga as pastas temporárias dos capítulos soltos.
			d.epubGen.CleanupTempLoose(j.Title)
		}
	}
	if len(allFiles) > 0 {
		d.mu.Lock()
		if job := d.jobs[jobID]; job != nil {
			job.EpubFiles = allFiles
		}
		d.mu.Unlock()
		formatLabel := "EPUB"
		switch format {
		case domain.ExportFormatPDF:
			formatLabel = "PDF"
		case domain.ExportFormatBoth:
			formatLabel = "EPUB + PDF"
		}
		d.bus.Publish(domain.Event{
			Type:    domain.EventEpubDone,
			JobID:   jobID,
			Message: fmt.Sprintf("%d arquivo(s) %s gerado(s)", len(allFiles), formatLabel),
		})
		d.persist(jobID)
		return allFiles, nil
	} else if lastErr != nil {
		d.bus.Publish(domain.Event{
			Type:    domain.EventError,
			JobID:   jobID,
			Message: "Exportação: " + lastErr.Error(),
		})
		return nil, lastErr
	}
	return nil, nil
}

// acquire pega o slot global (um capítulo por vez). Devolve false se o contexto
// for cancelado antes de conseguir - nesse caso NÃO se deve chamar release.
func (d *Downloader) acquire(ctx context.Context) bool {
	select {
	case d.slot <- struct{}{}:
		return true
	case <-ctx.Done():
		return false
	}
}

// release devolve o slot global para o próximo capítulo (de qualquer job).
func (d *Downloader) release() { <-d.slot }

// sleepUntil dorme até `until` respeitando o cancelamento do contexto. Devolve
// true se chegou ao horário, ou false se o contexto foi cancelado antes.
func (d *Downloader) sleepUntil(ctx context.Context, until time.Time) bool {
	dur := until.Sub(d.now())
	if dur <= 0 {
		return true
	}
	t := time.NewTimer(dur)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

// pause dorme dur respeitando o cancelamento do contexto (no-op se dur <= 0).
func (d *Downloader) pause(ctx context.Context, dur time.Duration) {
	if dur <= 0 {
		return
	}
	t := time.NewTimer(dur)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}

func (d *Downloader) runChapter(ctx context.Context, src domain.Source, job *domain.Job, i int) error {
	task := job.Tasks[i]
	ch := task.Chapter
	d.setTaskStatus(job.ID, i, domain.StatusRunning, "")
	d.persist(job.ID)
	// Avisa a UI que ESTE capítulo começou. Sem isso, o frontend só re-busca o
	// status nos eventos de conclusão/erro, então os capítulos seguintes ficavam
	// travados no ícone "na fila" e nunca mostravam o spinner de "baixando".
	d.bus.Publish(domain.Event{Type: domain.EventChapterStart, JobID: job.ID,
		ChapterNumber: ch.Number})
	chapterLabel := fmt.Sprintf("Cap %s", ch.Number)

	// capa do volume: entra como 001.jpg e empurra as páginas em +1
	shift := 0
	if len(task.Cover) > 0 {
		if err := d.store.SavePage(job.Title, task.Volume, chapterLabel, "001.jpg", task.Cover); err != nil {
			return err
		}
		shift = 1
	}

	// Aviso rápido: em download paralelo, p.Index pode chegar fora de ordem;
	// contamos páginas já salvas para o indicador de progresso não "andar pra trás".
	var donePagesMu sync.Mutex
	donePages := 0
	return src.DownloadChapter(ctx, ch, func(p domain.Page) error {
		name := fmt.Sprintf("%03d.jpg", p.Index+shift)
		if err := d.store.SavePage(job.Title, task.Volume, chapterLabel, name, p.Data); err != nil {
			return err
		}
		donePagesMu.Lock()
		donePages++
		count := donePages
		donePagesMu.Unlock()
		d.updateProgress(job.ID, i, count, p.Total)
		d.bus.Publish(domain.Event{
			Type: domain.EventProgress, JobID: job.ID, ChapterNumber: ch.Number,
			Page: count, TotalPages: p.Total,
		})
		return nil
	})
}

// persist grava o snapshot atual do job no repositório (no-op sem repo).
func (d *Downloader) persist(id string) {
	if d.repo == nil {
		return
	}
	if j, err := d.Get(id); err == nil {
		_ = d.repo.SaveJob(j)
	}
}

// List returns a snapshot copy of every job in deterministic FIFO queue order
// (oldest first, matching jobstore.LoadJobs).
func (d *Downloader) List() []domain.Job {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := make([]domain.Job, 0, len(d.jobs))
	for _, j := range d.jobs {
		out = append(out, copyJob(j))
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.Before(out[j].CreatedAt)
		}
		si, sj := seqOf(out[i].ID), seqOf(out[j].ID)
		if si != sj {
			return si < sj
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// Get returns a snapshot copy of one job.
func (d *Downloader) Get(id string) (domain.Job, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	j, ok := d.jobs[id]
	if !ok {
		return domain.Job{}, domain.ErrJobNotFound
	}
	return copyJob(j), nil
}

// Pause stops a running job or removes a queued job from the waiting queue,
// preserving its progress so it can be resumed later. When pausing the active
// job, the next valid job in the queue starts automatically as soon as the
// current run exits.
func (d *Downloader) Pause(id string) error {
	d.mu.Lock()
	j, ok := d.jobs[id]
	if !ok {
		d.mu.Unlock()
		return domain.ErrJobNotFound
	}
	switch j.Status {
	case domain.StatusCompleted, domain.StatusCanceled, domain.StatusFailed, domain.StatusPaused:
		d.mu.Unlock()
		return nil
	}
	if flag := d.pauseFlags[id]; flag != nil {
		flag.Store(true)
	}
	cancel := d.cancels[id]
	if cancel != nil {
		cancel()
	}
	removedFromQueue := d.removeFromQueueLocked(id)
	pausedQueued := false
	if removedFromQueue && j.Status == domain.StatusQueued {
		for i := range j.Tasks {
			if j.Tasks[i].Status == domain.StatusQueued {
				j.Tasks[i].Status = domain.StatusPaused
			}
		}
		j.Status = domain.StatusPaused
		pausedQueued = true
	}
	d.mu.Unlock()
	if pausedQueued {
		d.persist(id)
		d.bus.Publish(domain.Event{Type: domain.EventJobDone, JobID: id, Status: domain.StatusPaused})
	}
	return nil
}

// Cancel stops a running job or removes a queued job from the waiting queue.
func (d *Downloader) Cancel(id string) error {
	d.mu.Lock()
	j, exists := d.jobs[id]
	if !exists {
		d.mu.Unlock()
		return domain.ErrJobNotFound
	}
	if flag := d.pauseFlags[id]; flag != nil {
		flag.Store(false)
	}
	if cancel := d.cancels[id]; cancel != nil {
		cancel()
	}
	removedFromQueue := d.removeFromQueueLocked(id)
	canceledImmediate := false
	if (removedFromQueue && j.Status == domain.StatusQueued) || j.Status == domain.StatusPaused {
		for i := range j.Tasks {
			if j.Tasks[i].Status == domain.StatusQueued || j.Tasks[i].Status == domain.StatusPaused {
				j.Tasks[i].Status = domain.StatusCanceled
			}
		}
		j.Status = domain.StatusCanceled
		canceledImmediate = true
	}
	d.mu.Unlock()
	if canceledImmediate {
		d.persist(id)
		d.bus.Publish(domain.Event{Type: domain.EventJobDone, JobID: id, Status: domain.StatusCanceled})
	}
	return nil
}

func (d *Downloader) setJobStatus(id string, s domain.JobStatus) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if j := d.jobs[id]; j != nil {
		j.Status = s
	}
}

func (d *Downloader) setTaskStatus(id string, i int, s domain.JobStatus, errMsg string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if j := d.jobs[id]; j != nil && i < len(j.Tasks) {
		j.Tasks[i].Status = s
		j.Tasks[i].Error = errMsg
	}
}

func (d *Downloader) updateProgress(id string, i, page, total int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if j := d.jobs[id]; j != nil && i < len(j.Tasks) {
		j.Tasks[i].Page = page
		j.Tasks[i].TotalPages = total
	}
}

func (d *Downloader) markChapterDone(id string, i int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if j := d.jobs[id]; j != nil && i < len(j.Tasks) {
		j.Tasks[i].Status = domain.StatusCompleted
		j.CompletedChapters++
	}
}

func copyJob(j *domain.Job) domain.Job {
	c := *j
	c.Tasks = make([]domain.ChapterTask, len(j.Tasks))
	copy(c.Tasks, j.Tasks)
	if len(j.EpubFiles) > 0 {
		c.EpubFiles = make([]string, len(j.EpubFiles))
		copy(c.EpubFiles, j.EpubFiles)
	}
	return c
}
