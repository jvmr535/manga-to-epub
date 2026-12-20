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

// EpubSettings stores the user's default EPUB generation preferences.
type EpubSettings struct {
	AutoGenerate bool          `json:"autoGenerate"`
	Mode         EpubMode      `json:"mode"`
	Direction    EpubDirection `json:"direction"`
}

// DefaultEpubSettings returns sensible defaults for Kindle EPUB readers.
func DefaultEpubSettings() EpubSettings {
	return EpubSettings{
		AutoGenerate: true,
		Mode:         EpubModeVolume,
		Direction:    EpubDirectionLTR,
	}
}

// Valid checks whether mode and direction hold known values.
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
	return true
}

// EpubExportOptions configures an on-demand EPUB export.
type EpubExportOptions struct {
	Mode      EpubMode      `json:"mode"`      // "volume" | "chapter"
	Direction EpubDirection `json:"direction"` // "rtl" | "ltr"
	Volume    string        `json:"volume"`    // optional volume folder/name filter
	Chapter   string        `json:"chapter"`   // optional chapter folder/number filter
}

// EpubResult reports the generated EPUB files on disk.
type EpubResult struct {
	Dir   string   `json:"dir"`
	Count int      `json:"count"`
	Files []string `json:"files"` // basenames of generated .epub files
}
