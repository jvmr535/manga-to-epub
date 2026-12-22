package usecase

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"manga-to-epub/internal/domain"
)

type queuedBuild struct {
	id  string
	ctx context.Context
	run func(ctx context.Context, onProgress func(domain.ExportProgress)) ([]string, []string, error)
}

// BuildQueue executes EPUB/PDF assembly and export jobs in the background using
// a FIFO queue so users can keep navigating and adding new work freely.
// Each individual build job still parallelizes its own volumes/chapters via
// buildWorkers.
type BuildQueue struct {
	assembler *VolumeAssembler
	bus       *EventBus
	now       func() time.Time

	mu      sync.Mutex
	jobs    map[string]*domain.BuildJob
	cancels map[string]context.CancelFunc
	queue   []queuedBuild
	running bool
	seq     int
}

// NewBuildQueue creates a background BuildQueue.
func NewBuildQueue(assembler *VolumeAssembler, bus *EventBus) *BuildQueue {
	return &BuildQueue{
		assembler: assembler,
		bus:       bus,
		now:       time.Now,
		jobs:      map[string]*domain.BuildJob{},
		cancels:   map[string]context.CancelFunc{},
	}
}

// EnqueueAssemble schedules a VolumeAssembler build in the background queue.
func (q *BuildQueue) EnqueueAssemble(req domain.VolumeBuildRequest) (domain.BuildJob, error) {
	if q.assembler == nil {
		return domain.BuildJob{}, fmt.Errorf("montador de volumes indisponível")
	}
	if strings.TrimSpace(req.Author) == "" || strings.TrimSpace(req.WorkName) == "" || len(req.Volumes) == 0 {
		return domain.BuildJob{}, fmt.Errorf("requisição de montagem inválida")
	}
	job := domain.BuildJob{
		Kind:        "assemble",
		Author:      req.Author,
		WorkName:    req.WorkName,
		VolumeCount: len(req.Volumes),
		Format:      domain.NormalizeExportFormat(req.Format),
		Label:       "Na fila para montagem…",
	}
	return q.enqueue(job, func(ctx context.Context, onProgress func(domain.ExportProgress)) ([]string, []string, error) {
		res, err := q.assembler.BuildWithProgress(ctx, req, onProgress)
		if err != nil {
			return nil, res.SkippedChapters, err
		}
		return res.Files, res.SkippedChapters, nil
	}), nil
}

// EnqueueCustom schedules an arbitrary background build/export function in the FIFO queue.
func (q *BuildQueue) EnqueueCustom(meta domain.BuildJob, run func(ctx context.Context, onProgress func(domain.ExportProgress)) ([]string, []string, error)) domain.BuildJob {
	if meta.Kind == "" {
		meta.Kind = "export"
	}
	if meta.Label == "" {
		meta.Label = "Na fila para montagem…"
	}
	meta.Format = domain.NormalizeExportFormat(meta.Format)
	return q.enqueue(meta, run)
}

func (q *BuildQueue) enqueue(meta domain.BuildJob, run func(ctx context.Context, onProgress func(domain.ExportProgress)) ([]string, []string, error)) domain.BuildJob {
	q.mu.Lock()
	q.seq++
	id := "build-" + strconv.Itoa(q.seq)
	meta.ID = id
	meta.Status = domain.StatusQueued
	meta.CreatedAt = q.now()
	meta.Percent = 0
	meta.Error = ""
	meta.FinishedAt = nil

	jobCopy := meta
	q.jobs[id] = &jobCopy
	ctx, cancel := context.WithCancel(context.Background())
	q.cancels[id] = cancel
	q.queue = append(q.queue, queuedBuild{
		id:  id,
		ctx: ctx,
		run: run,
	})
	shouldStart := !q.running
	if shouldStart {
		q.running = true
	}
	snapshot := copyBuildJob(&jobCopy)
	q.mu.Unlock()

	q.publish(snapshot)
	if shouldStart {
		go q.worker()
	}
	return snapshot
}

func (q *BuildQueue) worker() {
	for {
		q.mu.Lock()
		if len(q.queue) == 0 {
			q.running = false
			q.mu.Unlock()
			return
		}
		item := q.queue[0]
		q.queue = q.queue[1:]
		job := q.jobs[item.id]
		if job == nil || item.ctx.Err() != nil {
			q.mu.Unlock()
			continue
		}
		job.Status = domain.StatusRunning
		job.Phase = "reading"
		job.Label = "Preparando montagem…"
		startSnap := copyBuildJob(job)
		q.mu.Unlock()

		q.publish(startSnap)

		files, skipped, err := item.run(item.ctx, func(p domain.ExportProgress) {
			q.mu.Lock()
			j := q.jobs[item.id]
			if j == nil || j.Status != domain.StatusRunning {
				q.mu.Unlock()
				return
			}
			j.Phase = p.Phase
			j.Label = p.Label
			j.Current = p.Current
			j.Total = p.Total
			j.Percent = p.Percent
			snap := copyBuildJob(j)
			q.mu.Unlock()
			q.publish(snap)
		})

		q.mu.Lock()
		cancel := q.cancels[item.id]
		delete(q.cancels, item.id)
		j := q.jobs[item.id]
		var endSnap *domain.BuildJob
		if j != nil {
			now := q.now()
			j.FinishedAt = &now
			j.Files = append([]string(nil), files...)
			j.SkippedChapters = append([]string(nil), skipped...)
			switch {
			case item.ctx.Err() != nil:
				j.Status = domain.StatusCanceled
				j.Phase = ""
				j.Label = "Montagem cancelada"
			case err != nil:
				j.Status = domain.StatusFailed
				j.Phase = ""
				j.Error = err.Error()
				j.Label = "Erro na montagem"
			default:
				j.Status = domain.StatusCompleted
				j.Phase = "done"
				j.Percent = 100
				j.Label = fmt.Sprintf("%d arquivo(s) montado(s)", len(files))
			}
			cp := copyBuildJob(j)
			endSnap = &cp
		}
		q.mu.Unlock()

		if cancel != nil {
			cancel()
		}
		if endSnap != nil {
			q.publish(*endSnap)
		}
	}
}

// List returns all build jobs ordered with active/queued jobs first, then most recent finished jobs.
func (q *BuildQueue) List() []domain.BuildJob {
	q.mu.Lock()
	defer q.mu.Unlock()
	out := make([]domain.BuildJob, 0, len(q.jobs))
	for _, j := range q.jobs {
		out = append(out, copyBuildJob(j))
	}
	sort.Slice(out, func(i, j int) bool {
		ai := out[i].Status == domain.StatusRunning || out[i].Status == domain.StatusQueued
		aj := out[j].Status == domain.StatusRunning || out[j].Status == domain.StatusQueued
		if ai != aj {
			return ai
		}
		if ai {
			// Active/queued in FIFO order
			return out[i].CreatedAt.Before(out[j].CreatedAt)
		}
		// Completed/failed/canceled: most recent first
		return out[i].CreatedAt.After(out[j].CreatedAt)
	})
	return out
}

// Get returns a snapshot of a single build job.
func (q *BuildQueue) Get(id string) (domain.BuildJob, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	j, ok := q.jobs[id]
	if !ok {
		return domain.BuildJob{}, domain.ErrNotFound
	}
	return copyBuildJob(j), nil
}

// Cancel cancels a running or queued build job.
func (q *BuildQueue) Cancel(id string) error {
	q.mu.Lock()
	j, ok := q.jobs[id]
	if !ok {
		q.mu.Unlock()
		return domain.ErrNotFound
	}
	if cancel := q.cancels[id]; cancel != nil {
		cancel()
		delete(q.cancels, id)
	}
	// Remove from pending queue if it hasn't started yet.
	for i, item := range q.queue {
		if item.id == id {
			q.queue = append(q.queue[:i], q.queue[i+1:]...)
			break
		}
	}
	var snap *domain.BuildJob
	if j.Status == domain.StatusQueued || j.Status == domain.StatusRunning {
		now := q.now()
		j.Status = domain.StatusCanceled
		j.Phase = ""
		j.Label = "Montagem cancelada"
		j.FinishedAt = &now
		cp := copyBuildJob(j)
		snap = &cp
	}
	q.mu.Unlock()
	if snap != nil {
		q.publish(*snap)
	}
	return nil
}

// ClearHistory removes all finished (completed/failed/canceled) build jobs.
func (q *BuildQueue) ClearHistory() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	removed := 0
	for id, j := range q.jobs {
		if j.Status == domain.StatusRunning || j.Status == domain.StatusQueued {
			continue
		}
		delete(q.jobs, id)
		removed++
	}
	return removed
}

func (q *BuildQueue) publish(job domain.BuildJob) {
	if q.bus == nil {
		return
	}
	cp := copyBuildJob(&job)
	q.bus.Publish(domain.Event{
		Type:     domain.EventBuildJobUpdate,
		JobID:    cp.ID,
		Status:   cp.Status,
		Phase:    cp.Phase,
		Percent:  cp.Percent,
		Message:  cp.Label,
		BuildJob: &cp,
	})
}

func copyBuildJob(j *domain.BuildJob) domain.BuildJob {
	c := *j
	if len(j.Files) > 0 {
		c.Files = append([]string(nil), j.Files...)
	}
	if len(j.SkippedChapters) > 0 {
		c.SkippedChapters = append([]string(nil), j.SkippedChapters...)
	}
	if j.FinishedAt != nil {
		t := *j.FinishedAt
		c.FinishedAt = &t
	}
	return c
}
