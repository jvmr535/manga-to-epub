package domain

import "time"

// LibraryIndexEntry stores the EPUB volumes and issues found on disk for a work
// during the last manual folder sync.
type LibraryIndexEntry struct {
	WorkKey  string    `json:"workKey"`
	WorkName string    `json:"workName"`
	Author   string    `json:"author"`
	Volumes  []string  `json:"volumes"` // normalized numbers, e.g. ["1", "2"]
	Issues   []string  `json:"issues"`  // normalized numbers, e.g. ["1", "10.5"]
	SyncedAt time.Time `json:"syncedAt"`
}

// LibrarySyncSummary reports the result of a full download folder sync.
type LibrarySyncSummary struct {
	Works    int       `json:"works"`
	Volumes  int       `json:"volumes"`
	Issues   int       `json:"issues"`
	SyncedAt time.Time `json:"syncedAt"`
}

// LibraryWorkStatus reports what volumes and issues of a work are already
// indexed in SQLite.
type LibraryWorkStatus struct {
	Found    bool      `json:"found"`
	Author   string    `json:"author,omitempty"`
	WorkName string    `json:"workName,omitempty"`
	Volumes  []string  `json:"volumes"`
	Issues   []string  `json:"issues"`
	SyncedAt time.Time `json:"syncedAt,omitempty"`
}
