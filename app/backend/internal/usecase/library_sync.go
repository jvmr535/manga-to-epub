package usecase

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"manga-to-epub/internal/domain"
	"manga-to-epub/internal/infra/epub"
)

// LibraryIndexStore persists the scanned EPUB/PDF inventory in SQLite.
type LibraryIndexStore interface {
	ReplaceLibraryIndex(entries []domain.LibraryIndexEntry) error
	LookupLibraryIndex(keys ...string) (domain.LibraryIndexEntry, bool, error)
	ListLibraryIndex() ([]domain.LibraryIndexEntry, error)
}

var (
	volTagRe = regexp.MustCompile(`(?i)\bVOL\.?\s*(\d+(?:\.\d+)?)\b`)
	capTagRe = regexp.MustCompile(`(?i)\bCAP\.?\s*(\d+(?:\.\d+)?)\b`)
)

// LibrarySync scans the user's download folder for EPUB and PDF files organized
// in <Root>/<Author>/<Work>/{Volumes,Issues}/*.{epub,pdf} and rewrites the
// SQLite index.
type LibrarySync struct {
	rootFn func() string
	index  LibraryIndexStore
}

// NewLibrarySync creates a LibrarySync service.
func NewLibrarySync(rootFn func() string, index LibraryIndexStore) *LibrarySync {
	return &LibrarySync{rootFn: rootFn, index: index}
}

// Sync walks the download directory and completely rewrites the SQLite index.
func (s *LibrarySync) Sync() (domain.LibrarySyncSummary, error) {
	now := time.Now()
	root := s.rootFn()
	summary := domain.LibrarySyncSummary{SyncedAt: now}
	if root == "" {
		return summary, nil
	}

	authorEntries, err := os.ReadDir(root)
	if err != nil {
		if os.IsNotExist(err) {
			return summary, s.index.ReplaceLibraryIndex(nil)
		}
		return summary, err
	}

	byKey := map[string]domain.LibraryIndexEntry{}

	for _, ae := range authorEntries {
		if !ae.IsDir() || strings.HasPrefix(ae.Name(), ".") {
			continue
		}
		authorName := ae.Name()
		authorPath := filepath.Join(root, authorName)
		workEntries, err := os.ReadDir(authorPath)
		if err != nil {
			continue
		}
		for _, we := range workEntries {
			if !we.IsDir() || strings.HasPrefix(we.Name(), ".") {
				continue
			}
			workName := we.Name()
			workPath := filepath.Join(authorPath, workName)
			volDir := filepath.Join(workPath, "Volumes")
			issDir := filepath.Join(workPath, "Issues")

			epubVols, pdfVols, volChapters := scanBookTags(volDir, volTagRe, true)
			epubIssues, pdfIssues, _ := scanBookTags(issDir, capTagRe, false)
			vols := mergeSortedNums(epubVols, pdfVols)
			issues := mergeSortedNums(epubIssues, pdfIssues)
			if len(vols) == 0 && len(issues) == 0 {
				continue
			}
			key := normalizeWorkKey(workName)
			existing, exists := byKey[key]
			if exists {
				existing.EpubVolumes = mergeSortedNums(existing.EpubVolumes, epubVols)
				existing.PdfVolumes = mergeSortedNums(existing.PdfVolumes, pdfVols)
				existing.EpubIssues = mergeSortedNums(existing.EpubIssues, epubIssues)
				existing.PdfIssues = mergeSortedNums(existing.PdfIssues, pdfIssues)
				existing.Volumes = mergeSortedNums(existing.EpubVolumes, existing.PdfVolumes)
				existing.Issues = mergeSortedNums(existing.EpubIssues, existing.PdfIssues)
				existing.Formats = detectFormats(existing.EpubVolumes, existing.EpubIssues, existing.PdfVolumes, existing.PdfIssues)
				existing.VolumeChapters = mergeVolumeChapters(existing.VolumeChapters, volChapters)
				byKey[key] = existing
			} else {
				byKey[key] = domain.LibraryIndexEntry{
					WorkKey:        key,
					WorkName:       workName,
					Author:         authorName,
					Volumes:        vols,
					Issues:         issues,
					Formats:        detectFormats(epubVols, epubIssues, pdfVols, pdfIssues),
					EpubVolumes:    epubVols,
					PdfVolumes:     pdfVols,
					EpubIssues:     epubIssues,
					PdfIssues:      pdfIssues,
					VolumeChapters: volChapters,
					SyncedAt:       now,
				}
			}
		}
	}

	entries := make([]domain.LibraryIndexEntry, 0, len(byKey))
	for _, e := range byKey {
		entries = append(entries, e)
		summary.Volumes += len(e.Volumes)
		summary.Issues += len(e.Issues)
		summary.EpubVolumes += len(e.EpubVolumes)
		summary.PdfVolumes += len(e.PdfVolumes)
		summary.EpubIssues += len(e.EpubIssues)
		summary.PdfIssues += len(e.PdfIssues)
	}
	if err := s.index.ReplaceLibraryIndex(entries); err != nil {
		return summary, err
	}
	summary.Works = len(entries)
	return summary, nil
}

// List returns all synced works stored in SQLite (no filesystem access).
func (s *LibrarySync) List() ([]domain.LibraryIndexEntry, error) {
	return s.index.ListLibraryIndex()
}

// Status reads ONLY from the SQLite index (no filesystem access on page load).
func (s *LibrarySync) Status(titles ...string) (domain.LibraryWorkStatus, error) {
	empty := domain.LibraryWorkStatus{
		Volumes:        []string{},
		Issues:         []string{},
		Formats:        []string{},
		EpubVolumes:    []string{},
		PdfVolumes:     []string{},
		EpubIssues:     []string{},
		PdfIssues:      []string{},
		VolumeChapters: map[string][]string{},
	}
	keys := make([]string, 0, len(titles))
	for _, t := range titles {
		if k := normalizeWorkKey(t); k != "" {
			keys = append(keys, k)
		}
	}
	entry, ok, err := s.index.LookupLibraryIndex(keys...)
	if err != nil {
		return empty, err
	}
	if !ok {
		return empty, nil
	}
	volChaps := entry.VolumeChapters
	if volChaps == nil {
		volChaps = map[string][]string{}
	}
	return domain.LibraryWorkStatus{
		Found:          true,
		Author:         entry.Author,
		WorkName:       entry.WorkName,
		Volumes:        entry.Volumes,
		Issues:         entry.Issues,
		Formats:        entry.Formats,
		EpubVolumes:    entry.EpubVolumes,
		PdfVolumes:     entry.PdfVolumes,
		EpubIssues:     entry.EpubIssues,
		PdfIssues:      entry.PdfIssues,
		VolumeChapters: volChaps,
		SyncedAt:       entry.SyncedAt,
	}, nil
}

func scanBookTags(dir string, re *regexp.Regexp, readTOC bool) (epubNums, pdfNums []string, volChapters map[string][]string) {
	volChapters = map[string][]string{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []string{}, []string{}, volChapters
	}
	seenEpub := map[string]bool{}
	seenPDF := map[string]bool{}
	for _, e := range entries {
		if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		ext := strings.ToLower(filepath.Ext(e.Name()))
		if ext != ".epub" && ext != ".pdf" {
			continue
		}
		m := re.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		norm := normalizeNum(m[1])
		if ext == ".epub" {
			if !seenEpub[norm] {
				seenEpub[norm] = true
				epubNums = append(epubNums, norm)
			}
			if readTOC {
				if chs, err := epub.ReadChapters(filepath.Join(dir, e.Name())); err == nil && len(chs) > 0 {
					volChapters[norm] = chs
				}
			}
		} else if ext == ".pdf" && !seenPDF[norm] {
			seenPDF[norm] = true
			pdfNums = append(pdfNums, norm)
		}
	}
	sortNumStrings(epubNums)
	sortNumStrings(pdfNums)
	if epubNums == nil {
		epubNums = []string{}
	}
	if pdfNums == nil {
		pdfNums = []string{}
	}
	return epubNums, pdfNums, volChapters
}

func mergeVolumeChapters(a, b map[string][]string) map[string][]string {
	out := map[string][]string{}
	for k, v := range a {
		if len(v) > 0 {
			out[k] = v
		}
	}
	for k, v := range b {
		if len(v) > 0 {
			if _, ok := out[k]; !ok {
				out[k] = v
			}
		}
	}
	return out
}

func detectFormats(epubVols, epubIssues, pdfVols, pdfIssues []string) []string {
	var out []string
	if len(epubVols) > 0 || len(epubIssues) > 0 {
		out = append(out, string(domain.ExportFormatEpub))
	}
	if len(pdfVols) > 0 || len(pdfIssues) > 0 {
		out = append(out, string(domain.ExportFormatPDF))
	}
	if out == nil {
		return []string{}
	}
	return out
}

func mergeSortedNums(a, b []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, x := range a {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	for _, x := range b {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	sortNumStrings(out)
	return out
}

func normalizeNum(s string) string {
	if n, err := strconv.ParseFloat(strings.TrimSpace(s), 64); err == nil {
		return strconv.FormatFloat(n, 'f', -1, 64)
	}
	return strings.TrimSpace(s)
}

func sortNumStrings(list []string) {
	sort.Slice(list, func(i, j int) bool {
		a, _ := strconv.ParseFloat(list[i], 64)
		b, _ := strconv.ParseFloat(list[j], 64)
		return a < b
	})
}

func normalizeWorkKey(s string) string {
	r := strings.NewReplacer("/", "_", "\\", "_", ":", "_", "*", "_", "?", "_", "\"", "_", "<", "_", ">", "_", "|", "_")
	return strings.ToLower(strings.TrimSpace(r.Replace(s)))
}
