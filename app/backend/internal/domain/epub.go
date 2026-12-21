package domain

// EpubMode defines how chapters are grouped into EPUB files.
type EpubMode string

const (
	EpubModeNone    EpubMode = "none"    // Não gerar EPUB (apenas imagens)
	EpubModeVolume  EpubMode = "volume"  // Um EPUB por volume (ou 1 único se capítulos soltos)
	EpubModeChapter EpubMode = "chapter" // Um EPUB por capítulo
)

// EpubDirection defines the reading direction in the Kindle EPUB viewer.
type EpubDirection string

const (
	EpubDirectionRTL EpubDirection = "rtl" // Direita → Esquerda (mangá)
	EpubDirectionLTR EpubDirection = "ltr" // Esquerda → Direita (HQ/webtoon)
)

// ExportFormat defines which output file format(s) to generate.
type ExportFormat string

const (
	ExportFormatEpub ExportFormat = "epub" // Apenas EPUB 3 (Kindle)
	ExportFormatPDF  ExportFormat = "pdf"  // Apenas PDF
	ExportFormatBoth ExportFormat = "both" // EPUB 3 + PDF
)

// NormalizeExportFormat coerces empty/unknown values to ExportFormatEpub.
func NormalizeExportFormat(f ExportFormat) ExportFormat {
	switch f {
	case ExportFormatPDF, ExportFormatBoth:
		return f
	default:
		return ExportFormatEpub
	}
}

// EpubSettings stores the user's default export generation preferences.
type EpubSettings struct {
	AutoGenerate bool          `json:"autoGenerate"`
	Mode         EpubMode      `json:"mode"`
	Direction    EpubDirection `json:"direction"`
	Format       ExportFormat  `json:"format,omitempty"`
}

// DefaultEpubSettings returns sensible defaults for readers.
func DefaultEpubSettings() EpubSettings {
	return EpubSettings{
		AutoGenerate: true,
		Mode:         EpubModeVolume,
		Direction:    EpubDirectionLTR,
		Format:       ExportFormatEpub,
	}
}

// Valid checks whether mode, direction, and format hold known values.
func (s EpubSettings) Valid() bool {
	switch s.Mode {
	case EpubModeNone, EpubModeVolume, EpubModeChapter:
	default:
		return false
	}
	switch s.Direction {
	case EpubDirectionRTL, EpubDirectionLTR:
	default:
		return false
	}
	switch s.Format {
	case "", ExportFormatEpub, ExportFormatPDF, ExportFormatBoth:
	default:
		return false
	}
	return true
}

// ExportProgress reports live progress while assembling EPUB/PDF volumes.
type ExportProgress struct {
	Phase   string `json:"phase"` // "reading" | "epub" | "pdf" | "sync"
	Label   string `json:"label"`
	Current int    `json:"current"`
	Total   int    `json:"total"`
	Percent int    `json:"percent"` // 0..100
}

// EpubExportOptions configures an on-demand EPUB/PDF export.
type EpubExportOptions struct {
	Mode       EpubMode             `json:"mode"`             // "volume" | "chapter"
	Direction  EpubDirection        `json:"direction"`        // "rtl" | "ltr"
	Format     ExportFormat         `json:"format,omitempty"` // "epub" | "pdf" | "both"
	Volume     string               `json:"volume"`           // optional volume folder/name filter
	Chapter    string               `json:"chapter"`          // optional chapter folder/number filter
	OnProgress func(ExportProgress) `json:"-"`                // optional live progress callback
}

// EpubResult reports the generated EPUB/PDF files on disk.
type EpubResult struct {
	Dir   string   `json:"dir"`
	Count int      `json:"count"`
	Files []string `json:"files"` // basenames of generated .epub / .pdf files
}
