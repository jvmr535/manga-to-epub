package domain

import "errors"

var (
	// ErrSourceNotFound is returned when a source id is unknown to the registry.
	ErrSourceNotFound = errors.New("source not found")
	// ErrJobNotFound is returned when a job id is unknown.
	ErrJobNotFound = errors.New("job not found")
	// ErrNotFound is a generic not-found from a source (unknown manga/chapter).
	ErrNotFound = errors.New("not found")
	// ErrNoPages means a chapter yielded zero pages.
	ErrNoPages = errors.New("nenhuma página capturada")
	// ErrNothingToRetry means a job has no pending chapters left to redo.
	ErrNothingToRetry = errors.New("nada para refazer — todos os capítulos já foram baixados")
	// ErrChapterExists means a move/rename target folder already holds that chapter.
	ErrChapterExists = errors.New("já existe um capítulo com esse número no destino")
	// ErrEditBusy means the manga has a download running/queued, so editing its
	// folder on disk would race with the writer. The user should wait it out.
	ErrEditBusy = errors.New("há um download em andamento para esta obra — aguarde terminar para consertar os volumes")
	// ErrNoCover means a cover removal was requested but the chapter has no pages.
	ErrNoCover = errors.New("este volume não tem capa para remover")
	// ErrBadOrder means a page reorder request didn't match the chapter's pages
	// on disk (wrong count, unknown/duplicate filename).
	ErrBadOrder = errors.New("ordem de páginas inválida")
)
