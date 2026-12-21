package domain

import "time"

// LibraryIndexEntry stores the EPUB/PDF volumes and issues found on disk for a
// work during the last manual folder sync.
type LibraryIndexEntry struct {
	WorkKey        string              `json:"workKey"`
	WorkName       string              `json:"workName"`
	Author         string              `json:"author"`
	Volumes        []string            `json:"volumes"`        // union of normalized volume numbers, e.g. ["1", "2"]
	Issues         []string            `json:"issues"`         // union of normalized issue numbers, e.g. ["1", "10.5"]
	Formats        []string            `json:"formats"`        // available formats on disk: ["epub"], ["pdf"], or ["epub", "pdf"]
	EpubVolumes    []string            `json:"epubVolumes"`    // normalized volume numbers with .epub
	PdfVolumes     []string            `json:"pdfVolumes"`     // normalized volume numbers with .pdf
	EpubIssues     []string            `json:"epubIssues"`     // normalized issue numbers with .epub
	PdfIssues      []string            `json:"pdfIssues"`      // normalized issue numbers with .pdf
	VolumeChapters map[string][]string `json:"volumeChapters"` // chapters found inside each volume EPUB, keyed by normalized volume number
	SyncedAt       time.Time           `json:"syncedAt"`
}

// LibrarySyncSummary reports the result of a full download folder sync.
type LibrarySyncSummary struct {
	Works       int       `json:"works"`
	Volumes     int       `json:"volumes"`
	Issues      int       `json:"issues"`
	EpubVolumes int       `json:"epubVolumes"`
	PdfVolumes  int       `json:"pdfVolumes"`
	EpubIssues  int       `json:"epubIssues"`
	PdfIssues   int       `json:"pdfIssues"`
	SyncedAt    time.Time `json:"syncedAt"`
}

// LibraryWorkStatus reports what volumes, issues, and formats of a work are
// already indexed in SQLite.
type LibraryWorkStatus struct {
	Found          bool                `json:"found"`
	Author         string              `json:"author,omitempty"`
	WorkName       string              `json:"workName,omitempty"`
	Volumes        []string            `json:"volumes"`
	Issues         []string            `json:"issues"`
	Formats        []string            `json:"formats"`
	EpubVolumes    []string            `json:"epubVolumes"`
	PdfVolumes     []string            `json:"pdfVolumes"`
	EpubIssues     []string            `json:"epubIssues"`
	PdfIssues      []string            `json:"pdfIssues"`
	VolumeChapters map[string][]string `json:"volumeChapters"`
	SyncedAt       time.Time           `json:"syncedAt,omitempty"`
}
