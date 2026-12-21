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

// VolumeAssemblyStatus describes whether a tracker volume has all its chapters
// downloaded locally in the work's Issues folder.
type VolumeAssemblyStatus string

const (
	VolumeStatusComplete VolumeAssemblyStatus = "complete"
	VolumeStatusPartial  VolumeAssemblyStatus = "partial"
	VolumeStatusMissing  VolumeAssemblyStatus = "missing"
)

// VolumeAssemblyItem summarizes one volume planned from local Issues and tracker metadata.
type VolumeAssemblyItem struct {
	Number           string               `json:"number"`
	Label            string               `json:"label"`
	Tag              string               `json:"tag"`
	Status           VolumeAssemblyStatus `json:"status"`
	AlreadyExists    bool                 `json:"alreadyExists"`
	LocalChapters    []string             `json:"localChapters"`
	MissingChapters  []Chapter            `json:"missingChapters"`
	ExpectedChapters []string             `json:"expectedChapters"`
}

// VolumeAssemblyPlan is returned by analyzing a work's local Issues folder against a tracker.
type VolumeAssemblyPlan struct {
	Author          string               `json:"author"`
	WorkName        string               `json:"workName"`
	Source          string               `json:"source"`
	Slug            string               `json:"slug"`
	Lang            string               `json:"lang"`
	Title           string               `json:"title"`
	Manga           *Manga               `json:"manga,omitempty"`
	LocalIssues     []string             `json:"localIssues"`
	PdfOnlyIssues   []string             `json:"pdfOnlyIssues"`
	ExistingVolumes []string             `json:"existingVolumes"`
	Volumes         []VolumeAssemblyItem `json:"volumes"`
	UnmappedLocal   []string             `json:"unmappedLocal"`
}

// VolumeBuildItem specifies a single volume to assemble from local chapter EPUBs.
type VolumeBuildItem struct {
	Number   string   `json:"number"`
	Label    string   `json:"label"`
	Chapters []string `json:"chapters"`
}

// VolumeBuildRequest configures assembling one or more volumes from Issues into Volumes.
type VolumeBuildRequest struct {
	Author    string            `json:"author"`
	WorkName  string            `json:"workName"`
	Volumes   []VolumeBuildItem `json:"volumes"`
	Direction EpubDirection     `json:"direction,omitempty"`
	Format    ExportFormat      `json:"format,omitempty"`
	Metadata  *Manga            `json:"metadata,omitempty"`
}

// VolumeBuildResult reports the assembled volume files created in Volumes/.
type VolumeBuildResult struct {
	Dir             string   `json:"dir"`
	Count           int      `json:"count"`
	Files           []string `json:"files"`
	IssuesPreserved bool     `json:"issuesPreserved"`
	SkippedChapters []string `json:"skippedChapters,omitempty"`
}
