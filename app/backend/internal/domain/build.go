package domain

import "time"

// BuildJob represents a background EPUB/PDF assembly or export task managed in a FIFO queue.
type BuildJob struct {
	ID              string       `json:"id"`
	Kind            string       `json:"kind"` // "assemble" | "export"
	Author          string       `json:"author,omitempty"`
	WorkName        string       `json:"workName"`
	VolumeCount     int          `json:"volumeCount"`
	Format          ExportFormat `json:"format"`
	Status          JobStatus    `json:"status"`
	Phase           string       `json:"phase,omitempty"`
	Label           string       `json:"label,omitempty"`
	Current         int          `json:"current,omitempty"`
	Total           int          `json:"total,omitempty"`
	Percent         int          `json:"percent,omitempty"`
	Files           []string     `json:"files,omitempty"`
	SkippedChapters []string     `json:"skippedChapters,omitempty"`
	Error           string       `json:"error,omitempty"`
	CreatedAt       time.Time    `json:"createdAt"`
	FinishedAt      *time.Time   `json:"finishedAt,omitempty"`
}
