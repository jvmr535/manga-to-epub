package usecase

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"

	"manga-to-epub/internal/domain"
	"manga-to-epub/internal/infra/epub"
	"manga-to-epub/internal/infra/pdf"
)

const (
	metadataFileName = "metadata.json"
	maxBuildWorkers  = 4
)

// buildWorkers calcula quantos workers usar em paralelo para montagem de
// volumes/capítulos, limitado pelos núcleos disponíveis e por maxBuildWorkers
// para equilibrar velocidade e uso de memória.
func buildWorkers(total int) int {
	if total <= 1 {
		return 1
	}
	w := runtime.GOMAXPROCS(0)
	if w > maxBuildWorkers {
		w = maxBuildWorkers
	}
	if w < 2 {
		w = 2
	}
	if total < w {
		return total
	}
	return w
}

// unitProgressReporter agrega o progresso de múltiplas unidades montadas em
// paralelo em um único percentual global (0..100) sem regressões.
type unitProgressReporter struct {
	mu      sync.Mutex
	total   int
	pcts    []int
	lastPct int
	fn      func(domain.ExportProgress)
}

func newUnitProgressReporter(total int, fn func(domain.ExportProgress)) *unitProgressReporter {
	if total <= 0 {
		total = 1
	}
	return &unitProgressReporter{
		total:   total,
		pcts:    make([]int, total),
		lastPct: -1,
		fn:      fn,
	}
}

func (r *unitProgressReporter) report(idx int, phase, label string, current, total, unitPct int) {
	if r == nil || r.fn == nil {
		return
	}
	if unitPct < 0 {
		unitPct = 0
	}
	if unitPct > 100 {
		unitPct = 100
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if idx >= 0 && idx < len(r.pcts) && unitPct > r.pcts[idx] {
		r.pcts[idx] = unitPct
	}
	sum := 0
	for _, p := range r.pcts {
		sum += p
	}
	overall := sum / r.total
	if overall < r.lastPct {
		overall = r.lastPct
	}
	r.lastPct = overall

	r.fn(domain.ExportProgress{
		Phase:   phase,
		Label:   label,
		Current: current,
		Total:   total,
		Percent: overall,
	})
}

// EpubStore provides read-only access to manga folders and page images for EPUB export.
type EpubStore interface {
	ScanManga(manga string) (domain.MangaTree, error)
	ListPages(manga, volume, chapter string) ([]string, error)
	ReadRawPage(manga, volFolder, chapterFolder, name string) ([]byte, error)
}

// EpubGenerator converts downloaded manga trees into Kindle-ready EPUB 3 files
// archived in Calibre's exact directory structure:
// <LibraryRoot>/<Author>/<BookTitle>/<BookTitle> - <Author>.epub
type EpubGenerator struct {
	store    EpubStore
	storeFor func(root string) EpubStore
	jobs     JobLister
	sanitize func(string) string
	metaMu   sync.Mutex
}

// NewEpubGenerator builds an EpubGenerator backed by a central store and a factory
// for arbitrary folders on disk.
func NewEpubGenerator(store EpubStore, storeFor func(root string) EpubStore, jobs JobLister, sanitize func(string) string) *EpubGenerator {
	return &EpubGenerator{
		store:    store,
		storeFor: storeFor,
		jobs:     jobs,
		sanitize: sanitize,
	}
}

func (g *EpubGenerator) cleanName(s string) string {
	if g.sanitize != nil {
		return g.sanitize(s)
	}
	r := strings.NewReplacer("/", "_", "\\", "_", ":", "_", "*", "_", "?", "_", "\"", "_", "<", "_", ">", "_", "|", "_")
	out := strings.TrimSpace(r.Replace(s))
	if out == "" {
		return "manga"
	}
	return out
}

// SaveMetadata persists the manga's metadata next to its downloaded chapters so
// later exports from "Meus Mangás" still include full Calibre metadata.
func (g *EpubGenerator) SaveMetadata(title string, meta domain.Manga) error {
	g.metaMu.Lock()
	defer g.metaMu.Unlock()
	tree, err := g.store.ScanManga(title)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(tree.Root, 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(tree.Root, metadataFileName), data, 0o644)
}

func loadMetadata(mangaRoot string) *domain.Manga {
	data, err := os.ReadFile(filepath.Join(mangaRoot, metadataFileName))
	if err != nil {
		return nil
	}
	var m domain.Manga
	if err := json.Unmarshal(data, &m); err != nil {
		return nil
	}
	return &m
}

// ExportJob generates EPUBs for the manga belonging to jobID.
func (g *EpubGenerator) ExportJob(jobID string, opts domain.EpubExportOptions) (domain.EpubResult, error) {
	if g.jobs == nil {
		return domain.EpubResult{}, domain.ErrJobNotFound
	}
	job, err := g.jobs.Get(jobID)
	if err != nil {
		return domain.EpubResult{}, err
	}
	return g.ExportMangaWithMeta(job.Title, opts, job.Metadata)
}

// ExportManga generates EPUBs for a manga inside the central download directory.
func (g *EpubGenerator) ExportManga(title string, opts domain.EpubExportOptions) (domain.EpubResult, error) {
	return g.ExportMangaWithMeta(title, opts, nil)
}

// ExportMangaWithMeta generates EPUBs with explicit metadata (falling back to
// metadata.json on disk when meta is nil).
func (g *EpubGenerator) ExportMangaWithMeta(title string, opts domain.EpubExportOptions, meta *domain.Manga) (domain.EpubResult, error) {
	tree, err := g.store.ScanManga(title)
	if err != nil {
		return domain.EpubResult{}, err
	}
	if meta == nil {
		meta = loadMetadata(tree.Root)
	} else {
		_ = g.SaveMetadata(title, *meta)
	}
	return g.exportWithStore(g.store, title, tree, opts, meta)
}

// ExportFolder generates EPUBs for an arbitrary manga folder on disk.
func (g *EpubGenerator) ExportFolder(path string, opts domain.EpubExportOptions) (domain.EpubResult, error) {
	if path == "" || !filepath.IsAbs(path) {
		return domain.EpubResult{}, domain.ErrNotFound
	}
	clean := filepath.Clean(path)
	info, err := os.Stat(clean)
	if err != nil || !info.IsDir() {
		return domain.EpubResult{}, domain.ErrNotFound
	}
	st := g.storeFor(filepath.Dir(clean))
	manga := filepath.Base(clean)
	tree, err := st.ScanManga(manga)
	if err != nil {
		return domain.EpubResult{}, err
	}
	meta := loadMetadata(tree.Root)
	return g.exportWithStore(st, manga, tree, opts, meta)
}

func (g *EpubGenerator) exportWithStore(st EpubStore, manga string, tree domain.MangaTree, opts domain.EpubExportOptions, meta *domain.Manga) (domain.EpubResult, error) {
	mode := opts.Mode
	if mode != domain.EpubModeChapter {
		mode = domain.EpubModeVolume
	}
	dir := string(opts.Direction)
	if dir != epub.DirectionRTL {
		dir = epub.DirectionLTR
	}
	format := domain.NormalizeExportFormat(opts.Format)
	wantEpub := format == domain.ExportFormatEpub || format == domain.ExportFormatBoth
	wantPDF := format == domain.ExportFormatPDF || format == domain.ExportFormatBoth

	// Author folder follows Calibre's exact convention:
	// <LibraryRoot>/<Author>/<BookTitle>/<BookTitle> - <Author>.epub
	libraryRoot := filepath.Dir(tree.Root)
	primaryAuthor := "Desconhecido"
	var authors, artists, subjects []string
	var description, date, publisher, language, bookIDPrefix string
	language = "pt-BR"
	if meta != nil {
		if len(meta.Authors) > 0 {
			primaryAuthor = meta.Authors[0]
			authors = meta.Authors
		}
		artists = meta.Artists
		description = meta.Description
		if meta.Year > 0 {
			date = strconv.Itoa(meta.Year)
		}
		publisher = meta.Publisher
		if meta.Language != "" {
			language = meta.Language
		}
		subjects = meta.Tags
		if meta.Demographic != "" {
			subjects = append(subjects, meta.Demographic)
		}
		if meta.MangaID != "" {
			bookIDPrefix = "urn:mangadex:" + meta.MangaID
		}
	}
	authorDir := g.cleanName(primaryAuthor)
	workTitle := tree.Manga
	if meta != nil && strings.TrimSpace(meta.TitleEN) != "" {
		workTitle = strings.TrimSpace(meta.TitleEN)
	}
	workDir := g.cleanName(workTitle)
	bucketDir := "Volumes"
	if mode == domain.EpubModeChapter {
		bucketDir = "Issues"
	}
	outRoot := filepath.Join(libraryRoot, authorDir, workDir, bucketDir)

	res := domain.EpubResult{
		Dir:   outRoot,
		Files: []string{},
	}

	loadChapter := func(volFolder string, ch domain.ChapterNode) (epub.Chapter, error) {
		var pages []epub.Page
		entries, err := os.ReadDir(chapterAbsPath(tree.Root, volFolder, ch.Folder))
		if err != nil {
			return epub.Chapter{}, err
		}
		var names []string
		for _, e := range entries {
			if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
				continue
			}
			ext := strings.ToLower(filepath.Ext(e.Name()))
			if ext == ".jpg" || ext == ".jpeg" || ext == ".png" || ext == ".webp" {
				names = append(names, e.Name())
			}
		}
		sortPageNames(names)
		for _, n := range names {
			data, err := st.ReadRawPage(manga, volFolder, ch.Folder, n)
			if err != nil {
				return epub.Chapter{}, err
			}
			pages = append(pages, epub.Page{Name: n, Data: data})
		}
		return epub.Chapter{
			Title: ch.Folder,
			Pages: pages,
		}, nil
	}

	volMatches := func(v domain.VolumeNode) bool {
		if opts.Volume == "" {
			return true
		}
		return v.Folder == opts.Volume || v.Name == opts.Volume
	}
	chMatches := func(c domain.ChapterNode) bool {
		if opts.Chapter == "" {
			return true
		}
		return c.Folder == opts.Chapter || c.Number == opts.Chapter
	}

	var reporter *unitProgressReporter

	writeBook := func(taskIdx int, title, seriesIndex string, chapters []epub.Chapter) ([]string, error) {
		totalPages := 0
		for _, ch := range chapters {
			totalPages += len(ch.Pages)
		}
		if totalPages == 0 {
			return nil, nil
		}
		cleanTitle := g.cleanName(title)
		// Layout: <LibraryRoot>/<Author>/<Work (EN)>/<Volumes|Issues>/<Title> - <Author>.<epub|pdf>
		var epubFile, pdfFile string
		var epubErr, pdfErr error

		runEpub := func() {
			fileName := fmt.Sprintf("%s - %s.epub", cleanTitle, authorDir)
			outPath := filepath.Join(outRoot, fileName)

			id := ""
			if bookIDPrefix != "" {
				if seriesIndex != "" {
					id = fmt.Sprintf("%s:%s:%s", bookIDPrefix, mode, seriesIndex)
				} else {
					id = fmt.Sprintf("%s:%s", bookIDPrefix, mode)
				}
			}

			epubStart, epubEnd := 20, 100
			if wantPDF {
				epubEnd = 60
			}
			reporter.report(taskIdx, "epub", fmt.Sprintf("Montando %s (EPUB)…", title), 0, totalPages, epubStart)

			cfg := epub.BookConfig{
				ID:          id,
				Title:       title,
				Series:      tree.Manga,
				SeriesIndex: seriesIndex,
				Authors:     authors,
				Artists:     artists,
				Description: description,
				Date:        date,
				Publisher:   publisher,
				Subjects:    subjects,
				Language:    language,
				Direction:   dir,
				Chapters:    chapters,
				OnProgress: func(cur, tot int) {
					if tot <= 0 {
						return
					}
					pct := epubStart + (cur*(epubEnd-epubStart))/tot
					reporter.report(taskIdx, "epub", fmt.Sprintf("Montando %s (EPUB) — pág. %d/%d", title, cur, tot), cur, tot, pct)
				},
			}
			if err := epub.WriteFile(outPath, cfg); err != nil {
				epubErr = err
				return
			}
			epubFile = fileName
		}

		runPDF := func() {
			pdfName := fmt.Sprintf("%s - %s.pdf", cleanTitle, authorDir)
			pdfPath := filepath.Join(outRoot, pdfName)
			pdfStart, pdfEnd := 20, 100
			if wantEpub {
				pdfStart = 60
			}
			reporter.report(taskIdx, "pdf", fmt.Sprintf("Montando %s (PDF)…", title), 0, totalPages, pdfStart)

			pdfChapters := make([]pdf.Chapter, 0, len(chapters))
			for _, ch := range chapters {
				pages := make([]pdf.Page, 0, len(ch.Pages))
				for _, p := range ch.Pages {
					pages = append(pages, pdf.Page{Name: p.Name, Data: p.Data})
				}
				pdfChapters = append(pdfChapters, pdf.Chapter{
					Title: ch.Title,
					Pages: pages,
				})
			}
			pdfCfg := pdf.BookConfig{
				Title:       title,
				Series:      tree.Manga,
				SeriesIndex: seriesIndex,
				Authors:     authors,
				Artists:     artists,
				Description: description,
				Date:        date,
				Publisher:   publisher,
				Subjects:    subjects,
				Language:    language,
				Chapters:    pdfChapters,
				OnProgress: func(cur, tot int) {
					if tot <= 0 {
						return
					}
					pct := pdfStart + (cur*(pdfEnd-pdfStart))/tot
					reporter.report(taskIdx, "pdf", fmt.Sprintf("Montando %s (PDF) — pág. %d/%d", title, cur, tot), cur, tot, pct)
				},
			}
			if err := pdf.WriteFile(pdfPath, pdfCfg); err != nil {
				pdfErr = err
				return
			}
			pdfFile = pdfName
		}

		if wantEpub && wantPDF {
			var wg sync.WaitGroup
			wg.Add(2)
			go func() {
				defer wg.Done()
				runEpub()
			}()
			go func() {
				defer wg.Done()
				runPDF()
			}()
			wg.Wait()
		} else if wantEpub {
			runEpub()
		} else if wantPDF {
			runPDF()
		}

		if epubErr != nil {
			return nil, epubErr
		}
		if pdfErr != nil {
			return nil, pdfErr
		}
		var out []string
		if epubFile != "" {
			out = append(out, epubFile)
		}
		if pdfFile != "" {
			out = append(out, pdfFile)
		}
		return out, nil
	}

	type exportTask struct {
		title       string
		seriesIndex string
		volFolder   string
		volName     string
		chapters    []domain.ChapterNode
	}

	var tasks []exportTask
	upperTitle := strings.ToUpper(strings.TrimSpace(tree.Manga))
	if mode == domain.EpubModeVolume {
		for _, vol := range tree.Volumes {
			if !volMatches(vol) {
				continue
			}
			var chs []domain.ChapterNode
			for _, ch := range vol.Chapters {
				if chMatches(ch) {
					chs = append(chs, ch)
				}
			}
			if len(chs) == 0 {
				continue
			}
			seriesIdx := extractFirstNumber(vol.Name)
			volTag := formatVolTag(seriesIdx, vol.Name)
			tasks = append(tasks, exportTask{
				title:       fmt.Sprintf("%s %s", upperTitle, volTag),
				seriesIndex: seriesIdx,
				volFolder:   vol.Folder,
				volName:     vol.Name,
				chapters:    chs,
			})
		}
		if opts.Volume == "" && len(tree.Loose) > 0 {
			var chs []domain.ChapterNode
			for _, ch := range tree.Loose {
				if chMatches(ch) {
					chs = append(chs, ch)
				}
			}
			if len(chs) > 0 {
				tasks = append(tasks, exportTask{
					title:       upperTitle,
					seriesIndex: "1",
					chapters:    chs,
				})
			}
		}
	} else {
		for _, vol := range tree.Volumes {
			if !volMatches(vol) {
				continue
			}
			for _, ch := range vol.Chapters {
				if !chMatches(ch) {
					continue
				}
				chTag := formatCapTag(ch.Number)
				tasks = append(tasks, exportTask{
					title:       fmt.Sprintf("%s %s", upperTitle, chTag),
					seriesIndex: ch.Number,
					volFolder:   vol.Folder,
					volName:     vol.Name,
					chapters:    []domain.ChapterNode{ch},
				})
			}
		}
		if opts.Volume == "" {
			for _, ch := range tree.Loose {
				if !chMatches(ch) {
					continue
				}
				chTag := formatCapTag(ch.Number)
				tasks = append(tasks, exportTask{
					title:       fmt.Sprintf("%s %s", upperTitle, chTag),
					seriesIndex: ch.Number,
					chapters:    []domain.ChapterNode{ch},
				})
			}
		}
	}

	if len(tasks) == 0 {
		return res, fmt.Errorf("nenhuma página encontrada para gerar arquivo")
	}

	reporter = newUnitProgressReporter(len(tasks), opts.OnProgress)
	taskFiles := make([][]string, len(tasks))
	var (
		errMu    sync.Mutex
		firstErr error
	)
	setErr := func(err error) {
		errMu.Lock()
		if firstErr == nil {
			firstErr = err
		}
		errMu.Unlock()
	}
	hasErr := func() bool {
		errMu.Lock()
		defer errMu.Unlock()
		return firstErr != nil
	}

	workers := buildWorkers(len(tasks))
	taskCh := make(chan int, len(tasks))
	for i := range tasks {
		taskCh <- i
	}
	close(taskCh)

	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range taskCh {
				if hasErr() {
					return
				}
				t := tasks[idx]
				chapters := make([]epub.Chapter, len(t.chapters))
				chErrs := make([]error, len(t.chapters))

				// Quando há apenas 1 unidade (ex.: um volume único), lê os capítulos em paralelo.
				if len(tasks) == 1 && len(t.chapters) > 1 {
					readWorkers := buildWorkers(len(t.chapters))
					chIdxCh := make(chan int, len(t.chapters))
					for ci := range t.chapters {
						chIdxCh <- ci
					}
					close(chIdxCh)
					var readDone sync.Mutex
					doneCount := 0
					var rwg sync.WaitGroup
					for rw := 0; rw < readWorkers; rw++ {
						rwg.Add(1)
						go func() {
							defer rwg.Done()
							for ci := range chIdxCh {
								ch := t.chapters[ci]
								ec, err := loadChapter(t.volFolder, ch)
								if err != nil {
									chErrs[ci] = err
									continue
								}
								chapters[ci] = ec
								readDone.Lock()
								doneCount++
								cur := doneCount
								readDone.Unlock()
								label := fmt.Sprintf("Lendo %s…", ch.Folder)
								if t.volName != "" {
									label = fmt.Sprintf("Lendo %s (%s)…", ch.Folder, t.volName)
								}
								reporter.report(idx, "reading", label, cur, len(t.chapters), (cur*20)/len(t.chapters))
							}
						}()
					}
					rwg.Wait()
				} else {
					for ci, ch := range t.chapters {
						label := fmt.Sprintf("Lendo %s…", ch.Folder)
						if t.volName != "" {
							label = fmt.Sprintf("Lendo %s (%s)…", ch.Folder, t.volName)
						}
						reporter.report(idx, "reading", label, ci+1, len(t.chapters), ((ci+1)*20)/len(t.chapters))
						ec, err := loadChapter(t.volFolder, ch)
						if err != nil {
							chErrs[ci] = err
							break
						}
						chapters[ci] = ec
					}
				}

				var nonEmpty []epub.Chapter
				for ci, err := range chErrs {
					if err != nil {
						ch := t.chapters[ci]
						if t.volName != "" {
							setErr(fmt.Errorf("epub ler %s/%s: %w", t.volName, ch.Folder, err))
						} else {
							setErr(fmt.Errorf("epub ler %s: %w", ch.Folder, err))
						}
						return
					}
					if len(chapters[ci].Pages) > 0 {
						nonEmpty = append(nonEmpty, chapters[ci])
					}
				}
				if len(nonEmpty) == 0 {
					reporter.report(idx, "reading", t.title, 1, 1, 100)
					continue
				}
				files, err := writeBook(idx, t.title, t.seriesIndex, nonEmpty)
				if err != nil {
					setErr(err)
					return
				}
				taskFiles[idx] = files
				reporter.report(idx, "reading", t.title, 1, 1, 100)
			}
		}()
	}
	wg.Wait()

	if firstErr != nil {
		return res, firstErr
	}
	for _, files := range taskFiles {
		res.Files = append(res.Files, files...)
	}
	res.Count = len(res.Files)

	if res.Count == 0 {
		return res, fmt.Errorf("nenhuma página encontrada para gerar arquivo")
	}
	return res, nil
}

func chapterAbsPath(root, volFolder, chFolder string) string {
	if volFolder == "" {
		return filepath.Join(root, chFolder)
	}
	return filepath.Join(root, volFolder, chFolder)
}

func sortPageNames(names []string) {
	for i := 1; i < len(names); i++ {
		for j := i; j > 0 && pageNumPrefix(names[j]) < pageNumPrefix(names[j-1]); j-- {
			names[j], names[j-1] = names[j-1], names[j]
		}
	}
}

func pageNumPrefix(name string) int {
	n := 0
	for _, c := range name {
		if c < '0' || c > '9' {
			break
		}
		n = n*10 + int(c-'0')
	}
	return n
}

func extractFirstNumber(s string) string {
	start := -1
	end := -1
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= '0' && c <= '9' {
			if start == -1 {
				start = i
			}
			end = i + 1
		} else if c == '.' && start != -1 && end == i {
			end = i + 1
		} else if start != -1 {
			break
		}
	}
	if start == -1 {
		return ""
	}
	out := strings.TrimSuffix(s[start:end], ".")
	// Strip leading zeros for Calibre series_index ("001" -> "1")
	if n, err := strconv.ParseFloat(out, 64); err == nil {
		return strconv.FormatFloat(n, 'f', -1, 64)
	}
	return out
}

// CleanupTempVolume removes the temporary raw image subfolder for a volume after
// its EPUB has been safely generated.
func (g *EpubGenerator) CleanupTempVolume(title, volFolder string) {
	if volFolder == "" {
		return
	}
	tree, err := g.store.ScanManga(title)
	if err != nil {
		return
	}
	_ = os.RemoveAll(filepath.Join(tree.Root, volFolder))
	g.removeMangaRootIfEmpty(tree.Root)
}

// CleanupTempLoose removes temporary loose chapter folders after their EPUB has
// been safely generated.
func (g *EpubGenerator) CleanupTempLoose(title string) {
	tree, err := g.store.ScanManga(title)
	if err != nil {
		return
	}
	for _, ch := range tree.Loose {
		_ = os.RemoveAll(filepath.Join(tree.Root, ch.Folder))
	}
	g.removeMangaRootIfEmpty(tree.Root)
}

// removeMangaRootIfEmpty deletes the temporary manga folder when no volume or
// chapter directories remain (ignoring metadata.json and dotfiles).
func (g *EpubGenerator) removeMangaRootIfEmpty(root string) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() && !strings.HasPrefix(name, ".") {
			return // ainda há volumes ou capítulos pendentes
		}
		if !e.IsDir() && name != metadataFileName && !strings.HasPrefix(name, ".") {
			return // mantém qualquer arquivo inesperado do usuário
		}
	}
	_ = os.RemoveAll(root)
}

func formatVolTag(seriesIdx, fallback string) string {
	if seriesIdx == "" {
		return "VOL." + strings.ToUpper(strings.TrimSpace(fallback))
	}
	if n, err := strconv.Atoi(seriesIdx); err == nil {
		return fmt.Sprintf("VOL.%02d", n)
	}
	return "VOL." + seriesIdx
}

func formatCapTag(num string) string {
	clean := strings.TrimSpace(num)
	if n, err := strconv.Atoi(clean); err == nil {
		return fmt.Sprintf("CAP.%02d", n)
	}
	return "CAP." + clean
}
