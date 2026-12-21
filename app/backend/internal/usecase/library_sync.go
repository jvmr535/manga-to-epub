package usecase

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"meumanga/internal/domain"
)

// LibraryIndexStore persists the scanned EPUB inventory in SQLite.
type LibraryIndexStore interface {
	ReplaceLibraryIndex(entries []domain.LibraryIndexEntry) error
	LookupLibraryIndex(keys ...string) (domain.LibraryIndexEntry, bool, error)
	ListLibraryIndex() ([]domain.LibraryIndexEntry, error)
}

var (
	volTagRe = regexp.MustCompile(`(?i)\bVOL\.?\s*(\d+(?:\.\d+)?)\b`)
	capTagRe = regexp.MustCompile(`(?i)\bCAP\.?\s*(\d+(?:\.\d+)?)\b`)
)

// LibrarySync scans the user's download folder for EPUB files organized in
// <Root>/<Author>/<Work>/{Volumes,Issues}/*.epub and rewrites the SQLite index.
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
	totalVols := 0
	totalIssues := 0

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
			vols := scanEpubTags(filepath.Join(workPath, "Volumes"), volTagRe)
			issues := scanEpubTags(filepath.Join(workPath, "Issues"), capTagRe)
			if len(vols) == 0 && len(issues) == 0 {
				continue
			}
			key := normalizeWorkKey(workName)
			existing, exists := byKey[key]
			if exists {
				existing.Volumes = mergeSortedNums(existing.Volumes, vols)
				existing.Issues = mergeSortedNums(existing.Issues, issues)
				byKey[key] = existing
			} else {
				byKey[key] = domain.LibraryIndexEntry{
					WorkKey:  key,
					WorkName: workName,
					Author:   authorName,
					Volumes:  vols,
					Issues:   issues,
					SyncedAt: now,
				}
			}
			totalVols += len(vols)
			totalIssues += len(issues)
		}
	}

	entries := make([]domain.LibraryIndexEntry, 0, len(byKey))
	for _, e := range byKey {
		entries = append(entries, e)
	}
	if err := s.index.ReplaceLibraryIndex(entries); err != nil {
		return summary, err
	}
	summary.Works = len(entries)
	summary.Volumes = totalVols
	summary.Issues = totalIssues
	return summary, nil
}

// List returns all synced works stored in SQLite (no filesystem access).
func (s *LibrarySync) List() ([]domain.LibraryIndexEntry, error) {
	return s.index.ListLibraryIndex()
}

// Status reads ONLY from the SQLite index (no filesystem access on page load).
func (s *LibrarySync) Status(titles ...string) (domain.LibraryWorkStatus, error) {
	keys := make([]string, 0, len(titles))
	for _, t := range titles {
		if k := normalizeWorkKey(t); k != "" {
			keys = append(keys, k)
		}
	}
	entry, ok, err := s.index.LookupLibraryIndex(keys...)
	if err != nil {
		return domain.LibraryWorkStatus{Volumes: []string{}, Issues: []string{}}, err
	}
	if !ok {
		return domain.LibraryWorkStatus{Found: false, Volumes: []string{}, Issues: []string{}}, nil
	}
	return domain.LibraryWorkStatus{
		Found:    true,
		Author:   entry.Author,
		WorkName: entry.WorkName,
		Volumes:  entry.Volumes,
		Issues:   entry.Issues,
		SyncedAt: entry.SyncedAt,
	}, nil
}

func scanEpubTags(dir string, re *regexp.Regexp) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []string{}
	}
	seen := map[string]bool{}
	var out []string
	for _, e := range entries {
		if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		if strings.ToLower(filepath.Ext(e.Name())) != ".epub" {
			continue
		}
		m := re.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		norm := normalizeNum(m[1])
		if !seen[norm] {
			seen[norm] = true
			out = append(out, norm)
		}
	}
	sortNumStrings(out)
	return out
}

func mergeSortedNums(a, b []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, x := range append(a, b...) {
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
