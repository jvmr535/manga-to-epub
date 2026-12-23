package usecase

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"

	"manga-to-epub/internal/domain"
	"manga-to-epub/internal/infra/epub"
	"manga-to-epub/internal/infra/pdf"
)

// VolumeAnalyzeRequest configures analyzing a work's local Issues folder against a tracker.
type VolumeAnalyzeRequest struct {
	Author   string `json:"author"`
	WorkName string `json:"workName"`
	Source   string `json:"source"`
	Slug     string `json:"slug"`
	Lang     string `json:"lang"`
}

// VolumeAssembler analyzes local chapter EPUBs in <Root>/<Author>/<Work>/Issues
// against tracker volume metadata and assembles volume EPUBs (and optionally PDFs)
// into <Root>/<Author>/<Work>/Volumes without modifying or removing Issues/.
type VolumeAssembler struct {
	rootFn   func() string
	library  *Library
	sync     *LibrarySync
	sanitize func(string) string
}

// NewVolumeAssembler creates a VolumeAssembler service.
func NewVolumeAssembler(rootFn func() string, library *Library, sync *LibrarySync, sanitize func(string) string) *VolumeAssembler {
	return &VolumeAssembler{
		rootFn:   rootFn,
		library:  library,
		sync:     sync,
		sanitize: sanitize,
	}
}

func (a *VolumeAssembler) cleanName(s string) string {
	if a.sanitize != nil {
		return a.sanitize(s)
	}
	r := strings.NewReplacer("/", "_", "\\", "_", ":", "_", "*", "_", "?", "_", "\"", "_", "<", "_", ">", "_", "|", "_")
	out := strings.TrimSpace(r.Replace(s))
	if out == "" {
		return "manga"
	}
	return out
}

func (a *VolumeAssembler) workDir(author, workName string) (string, error) {
	root := strings.TrimSpace(a.rootFn())
	if root == "" {
		return "", fmt.Errorf("pasta de downloads não configurada")
	}
	cleanAuthor := filepath.Base(strings.TrimSpace(author))
	cleanWork := filepath.Base(strings.TrimSpace(workName))
	if cleanAuthor == "" || cleanAuthor == "." || cleanAuthor == ".." ||
		cleanWork == "" || cleanWork == "." || cleanWork == ".." {
		return "", domain.ErrNotFound
	}
	target := filepath.Join(root, cleanAuthor, cleanWork)
	if info, err := os.Stat(target); err != nil || !info.IsDir() {
		return "", domain.ErrNotFound
	}
	return target, nil
}

// Analyze scans <Root>/<Author>/<Work>/Issues for downloaded chapter EPUBs and
// compares them against the tracker's official volume grouping for the chosen language.
func (a *VolumeAssembler) Analyze(ctx context.Context, req VolumeAnalyzeRequest) (domain.VolumeAssemblyPlan, error) {
	workPath, err := a.workDir(req.Author, req.WorkName)
	if err != nil {
		return domain.VolumeAssemblyPlan{}, err
	}

	issDir := filepath.Join(workPath, "Issues")
	volDir := filepath.Join(workPath, "Volumes")

	localByNum := scanIssueEPUBs(issDir)
	epubIssues, pdfIssues, _ := scanBookTags(issDir, capTagRe, false)
	epubSet := toSet(epubIssues)
	var pdfOnly []string
	for _, n := range pdfIssues {
		if !epubSet[n] {
			pdfOnly = append(pdfOnly, n)
		}
	}
	if pdfOnly == nil {
		pdfOnly = []string{}
	}

	epubVols, pdfVols, _ := scanBookTags(volDir, volTagRe, false)
	existingVols := mergeSortedNums(epubVols, pdfVols)
	existingVolSet := toSet(existingVols)
	// Consider a split volume (e.g. "2.1" or "2.2") as satisfying parent volume "2"
	// so the analyzer does not treat it as missing when at least one half exists.
	for _, ev := range existingVols {
		if base, _, ok := strings.Cut(ev, "."); ok && base != "" {
			existingVolSet[base] = true
		}
	}

	lang := strings.TrimSpace(req.Lang)
	if lang != "en" {
		lang = "pt-br"
	}

	plan := domain.VolumeAssemblyPlan{
		Author:          req.Author,
		WorkName:        req.WorkName,
		Source:          req.Source,
		Slug:            req.Slug,
		Lang:            lang,
		Title:           req.WorkName,
		LocalIssues:     epubIssues,
		PdfOnlyIssues:   pdfOnly,
		ExistingVolumes: existingVols,
		Volumes:         []domain.VolumeAssemblyItem{},
		UnmappedLocal:   []string{},
	}

	if req.Source == "" || req.Slug == "" || a.library == nil {
		plan.UnmappedLocal = append([]string{}, epubIssues...)
		return plan, nil
	}

	list, err := a.library.Chapters(domain.WithLang(ctx, lang), req.Source, req.Slug)
	if err != nil {
		return domain.VolumeAssemblyPlan{}, err
	}
	plan.Title = list.Manga.Title
	m := list.Manga
	plan.Manga = &m

	type volGroup struct {
		number   string
		label    string
		chapters []domain.Chapter
		seen     map[string]bool
	}
	groups := map[string]*volGroup{}

	for _, ch := range list.Chapters {
		volLabel := strings.TrimSpace(ch.Volume)
		if volLabel == "" {
			continue
		}
		volNum := extractFirstNumber(volLabel)
		if volNum == "" {
			volNum = strings.ToLower(volLabel)
		}
		g, ok := groups[volNum]
		if !ok {
			g = &volGroup{
				number: volNum,
				label:  volLabel,
				seen:   map[string]bool{},
			}
			groups[volNum] = g
		}
		chNum := normalizeNum(ch.Number)
		if chNum == "" || g.seen[chNum] {
			continue
		}
		g.seen[chNum] = true
		g.chapters = append(g.chapters, ch)
	}

	volKeys := make([]string, 0, len(groups))
	for k := range groups {
		volKeys = append(volKeys, k)
	}
	sortNumStrings(volKeys)

	mappedLocal := map[string]bool{}
	for _, vk := range volKeys {
		g := groups[vk]
		sort.Slice(g.chapters, func(i, j int) bool {
			ai, _ := strconv.ParseFloat(strings.TrimSpace(g.chapters[i].Number), 64)
			aj, _ := strconv.ParseFloat(strings.TrimSpace(g.chapters[j].Number), 64)
			return ai < aj
		})

		localChs := []string{}
		expectedChs := []string{}
		missingChs := []domain.Chapter{}

		for _, ch := range g.chapters {
			norm := normalizeNum(ch.Number)
			expectedChs = append(expectedChs, norm)
			if _, ok := localByNum[norm]; ok {
				localChs = append(localChs, norm)
				mappedLocal[norm] = true
			} else {
				missingChs = append(missingChs, ch)
			}
		}

		status := domain.VolumeStatusMissing
		switch {
		case len(localChs) > 0 && len(missingChs) == 0:
			status = domain.VolumeStatusComplete
		case len(localChs) > 0 && len(missingChs) > 0:
			status = domain.VolumeStatusPartial
		}

		plan.Volumes = append(plan.Volumes, domain.VolumeAssemblyItem{
			Number:           g.number,
			Label:            g.label,
			Tag:              formatVolTag(g.number, g.label),
			Status:           status,
			AlreadyExists:    existingVolSet[g.number],
			LocalChapters:    localChs,
			MissingChapters:  missingChs,
			ExpectedChapters: expectedChs,
		})
	}

	for _, n := range epubIssues {
		if !mappedLocal[n] {
			plan.UnmappedLocal = append(plan.UnmappedLocal, n)
		}
	}
	return plan, nil
}

// Build assembles the requested volumes by extracting ordered pages from the
// local chapter EPUBs in Issues/ and writing new volume files into Volumes/.
// Files inside Issues/ are never modified or deleted.
func (a *VolumeAssembler) Build(ctx context.Context, req domain.VolumeBuildRequest) (domain.VolumeBuildResult, error) {
	return a.BuildWithProgress(ctx, req, nil)
}

// BuildWithProgress behaves like Build and optionally reports incremental progress
// as local chapters are read and volume EPUB/PDF files are assembled.
func (a *VolumeAssembler) BuildWithProgress(ctx context.Context, req domain.VolumeBuildRequest, onProgress func(domain.ExportProgress)) (domain.VolumeBuildResult, error) {
	if len(req.Volumes) == 0 {
		return domain.VolumeBuildResult{}, fmt.Errorf("nenhum volume selecionado para montagem")
	}
	workPath, err := a.workDir(req.Author, req.WorkName)
	if err != nil {
		return domain.VolumeBuildResult{}, err
	}

	issDir := filepath.Join(workPath, "Issues")
	outRoot := filepath.Join(workPath, "Volumes")
	localByNum := scanIssueEPUBs(issDir)
	if len(localByNum) == 0 {
		return domain.VolumeBuildResult{}, fmt.Errorf("nenhum capítulo EPUB encontrado na pasta Issues")
	}

	format := domain.NormalizeExportFormat(req.Format)
	wantEpub := format == domain.ExportFormatEpub || format == domain.ExportFormatBoth
	wantPDF := format == domain.ExportFormatPDF || format == domain.ExportFormatBoth
	dir := string(req.Direction)
	if dir != epub.DirectionRTL {
		dir = epub.DirectionLTR
	}

	authorDir := a.cleanName(req.Author)
	workTitle := strings.TrimSpace(req.WorkName)
	res := domain.VolumeBuildResult{
		Dir:             outRoot,
		Files:           []string{},
		IssuesPreserved: true,
	}
	totalVols := len(req.Volumes)
	reporter := newUnitProgressReporter(totalVols, func(p domain.ExportProgress) {
		if onProgress == nil {
			return
		}
		if p.Phase != "sync" && p.Phase != "done" && p.Percent > 96 {
			p.Percent = 96
		}
		onProgress(p)
	})
	emitFinal := func(phase, label string, percent int) {
		if onProgress == nil {
			return
		}
		onProgress(domain.ExportProgress{
			Phase:   phase,
			Label:   label,
			Current: 1,
			Total:   1,
			Percent: percent,
		})
	}

	volFiles := make([][]string, totalVols)
	volSkipped := make([][]string, totalVols)
	var (
		errMu    sync.Mutex
		firstErr error
	)
	setErr := func(e error) {
		errMu.Lock()
		if firstErr == nil {
			firstErr = e
		}
		errMu.Unlock()
	}
	hasErr := func() bool {
		errMu.Lock()
		defer errMu.Unlock()
		return firstErr != nil
	}

	workers := buildWorkers(totalVols)
	volCh := make(chan int, totalVols)
	for vi := range req.Volumes {
		volCh <- vi
	}
	close(volCh)

	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for vi := range volCh {
				if hasErr() {
					return
				}
				if err := ctx.Err(); err != nil {
					setErr(err)
					return
				}
				vol := req.Volumes[vi]
				seriesIdx := extractFirstNumber(vol.Number)
				if seriesIdx == "" {
					seriesIdx = extractFirstNumber(vol.Label)
				}
				volTag := formatVolTag(seriesIdx, vol.Label)

				chNums := make([]string, 0, len(vol.Chapters))
				seenCh := map[string]bool{}
				for _, raw := range vol.Chapters {
					norm := normalizeNum(raw)
					if norm == "" || seenCh[norm] {
						continue
					}
					seenCh[norm] = true
					chNums = append(chNums, norm)
				}
				sortNumStrings(chNums)

				readResults := make([]struct {
					meta    epub.BookMetadata
					pages   []epub.Page
					skipped bool
					err     error
				}, len(chNums))

				readOne := func(ci int) {
					num := chNums[ci]
					epubPath, ok := localByNum[num]
					if !ok {
						readResults[ci].skipped = true
						return
					}
					meta, pages, err := epub.ReadPages(epubPath)
					if err != nil {
						readResults[ci].err = fmt.Errorf("ler capítulo %s: %w", num, err)
						return
					}
					readResults[ci].meta = meta
					readResults[ci].pages = pages
				}

				if totalVols == 1 && len(chNums) > 1 {
					readWorkers := buildWorkers(len(chNums))
					ciCh := make(chan int, len(chNums))
					for ci := range chNums {
						ciCh <- ci
					}
					close(ciCh)
					var doneMu sync.Mutex
					doneCount := 0
					var rwg sync.WaitGroup
					for rw := 0; rw < readWorkers; rw++ {
						rwg.Add(1)
						go func() {
							defer rwg.Done()
							for ci := range ciCh {
								if ctx.Err() != nil {
									return
								}
								readOne(ci)
								doneMu.Lock()
								doneCount++
								cur := doneCount
								doneMu.Unlock()
								reporter.report(vi, "reading", fmt.Sprintf("Lendo Cap %s (%s)…", chNums[ci], volTag), cur, len(chNums), (cur*40)/len(chNums))
							}
						}()
					}
					rwg.Wait()
				} else {
					for ci, num := range chNums {
						if err := ctx.Err(); err != nil {
							setErr(err)
							return
						}
						readPct := 0
						if len(chNums) > 0 {
							readPct = (ci * 40) / len(chNums)
						}
						reporter.report(vi, "reading", fmt.Sprintf("Lendo Cap %s (%s)…", num, volTag), ci+1, len(chNums), readPct)
						readOne(ci)
						if readResults[ci].err != nil {
							break
						}
					}
				}

				var chapters []epub.Chapter
				var fallbackMeta epub.BookMetadata
				hasFallbackMeta := false
				for ci, num := range chNums {
					rr := readResults[ci]
					if rr.err != nil {
						setErr(rr.err)
						return
					}
					if rr.skipped {
						volSkipped[vi] = append(volSkipped[vi], num)
						continue
					}
					if !hasFallbackMeta {
						fallbackMeta = rr.meta
						hasFallbackMeta = true
					}
					if len(rr.pages) > 0 {
						chapters = append(chapters, epub.Chapter{
							Title: "Cap " + num,
							Pages: rr.pages,
						})
					}
				}

				if len(chapters) == 0 {
					reporter.report(vi, "reading", volTag, 1, 1, 100)
					continue
				}

				bookTitle := fmt.Sprintf("%s %s", strings.ToUpper(workTitle), volTag)
				cleanTitle := a.cleanName(bookTitle)
				totalPages := 0
				for _, ch := range chapters {
					totalPages += len(ch.Pages)
				}

				authors, artists, subjects := fallbackMeta.Authors, fallbackMeta.Artists, fallbackMeta.Subjects
				description, date, publisher, language := fallbackMeta.Description, fallbackMeta.Date, fallbackMeta.Publisher, fallbackMeta.Language
				bookID := ""
				if req.Metadata != nil {
					if len(req.Metadata.Authors) > 0 {
						authors = req.Metadata.Authors
					}
					if len(req.Metadata.Artists) > 0 {
						artists = req.Metadata.Artists
					}
					if req.Metadata.Description != "" {
						description = req.Metadata.Description
					}
					if req.Metadata.Year > 0 {
						date = strconv.Itoa(req.Metadata.Year)
					}
					if req.Metadata.Publisher != "" {
						publisher = req.Metadata.Publisher
					}
					if req.Metadata.Language != "" {
						language = req.Metadata.Language
					}
					if len(req.Metadata.Tags) > 0 {
						subjects = append([]string{}, req.Metadata.Tags...)
						if req.Metadata.Demographic != "" {
							subjects = append(subjects, req.Metadata.Demographic)
						}
					}
					if req.Metadata.MangaID != "" && seriesIdx != "" {
						bookID = fmt.Sprintf("urn:mangadex:%s:volume:%s", req.Metadata.MangaID, seriesIdx)
					}
				}
				if len(authors) == 0 && strings.TrimSpace(req.Author) != "" {
					authors = []string{strings.TrimSpace(req.Author)}
				}
				if language == "" {
					language = "pt-BR"
				}

				var epubFile, pdfFile string
				var epubErr, pdfErr error

				runEpub := func() {
					fileName := fmt.Sprintf("%s - %s.epub", cleanTitle, authorDir)
					outPath := filepath.Join(outRoot, fileName)
					epubStart, epubEnd := 40, 100
					if wantPDF {
						epubEnd = 70
					}
					reporter.report(vi, "epub", fmt.Sprintf("Montando %s (EPUB)…", volTag), 0, totalPages, epubStart)
					cfg := epub.BookConfig{
						ID:          bookID,
						Title:       bookTitle,
						Series:      workTitle,
						SeriesIndex: seriesIdx,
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
							reporter.report(vi, "epub", fmt.Sprintf("Montando %s (EPUB) — pág. %d/%d", volTag, cur, tot), cur, tot, pct)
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
					pdfStart, pdfEnd := 40, 100
					if wantEpub {
						pdfStart = 70
					}
					reporter.report(vi, "pdf", fmt.Sprintf("Montando %s (PDF)…", volTag), 0, totalPages, pdfStart)
					pdfChapters := make([]pdf.Chapter, 0, len(chapters))
					for _, ch := range chapters {
						pages := make([]pdf.Page, 0, len(ch.Pages))
						for _, p := range ch.Pages {
							pages = append(pages, pdf.Page{Name: p.Name, Data: p.Data})
						}
						pdfChapters = append(pdfChapters, pdf.Chapter{Title: ch.Title, Pages: pages})
					}
					pdfCfg := pdf.BookConfig{
						Title:       bookTitle,
						Series:      workTitle,
						SeriesIndex: seriesIdx,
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
							reporter.report(vi, "pdf", fmt.Sprintf("Montando %s (PDF) — pág. %d/%d", volTag, cur, tot), cur, tot, pct)
						},
					}
					if err := pdf.WriteFile(pdfPath, pdfCfg); err != nil {
						pdfErr = err
						return
					}
					pdfFile = pdfName
				}

				if wantEpub && wantPDF {
					var fwg sync.WaitGroup
					fwg.Add(2)
					go func() {
						defer fwg.Done()
						runEpub()
					}()
					go func() {
						defer fwg.Done()
						runPDF()
					}()
					fwg.Wait()
				} else if wantEpub {
					runEpub()
				} else if wantPDF {
					runPDF()
				}

				if epubErr != nil {
					setErr(epubErr)
					return
				}
				if pdfErr != nil {
					setErr(pdfErr)
					return
				}
				if epubFile != "" {
					volFiles[vi] = append(volFiles[vi], epubFile)
				}
				if pdfFile != "" {
					volFiles[vi] = append(volFiles[vi], pdfFile)
				}
				reporter.report(vi, "reading", volTag, 1, 1, 100)
			}
		}()
	}
	wg.Wait()

	skippedSet := map[string]bool{}
	for _, list := range volSkipped {
		for _, num := range list {
			if !skippedSet[num] {
				skippedSet[num] = true
				res.SkippedChapters = append(res.SkippedChapters, num)
			}
		}
	}
	for _, files := range volFiles {
		res.Files = append(res.Files, files...)
	}
	res.Count = len(res.Files)
	if len(res.SkippedChapters) > 0 {
		sortNumStrings(res.SkippedChapters)
	}
	if firstErr != nil {
		return res, firstErr
	}
	if res.Count == 0 {
		return res, fmt.Errorf("nenhum volume pôde ser montado com os capítulos locais")
	}

	if a.sync != nil {
		emitFinal("sync", "Atualizando biblioteca…", 98)
		_, _ = a.sync.Sync()
	}
	emitFinal("done", "Montagem concluída!", 100)
	return res, nil
}

func scanIssueEPUBs(dir string) map[string]string {
	out := map[string]string{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return out
	}
	for _, e := range entries {
		if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		if strings.ToLower(filepath.Ext(e.Name())) != ".epub" {
			continue
		}
		m := capTagRe.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		norm := normalizeNum(m[1])
		if _, exists := out[norm]; !exists {
			out[norm] = filepath.Join(dir, e.Name())
		}
	}
	return out
}

func toSet(items []string) map[string]bool {
	s := make(map[string]bool, len(items))
	for _, it := range items {
		s[it] = true
	}
	return s
}
