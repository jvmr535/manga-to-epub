package jobstore

import (
	"encoding/json"
	"strings"
	"time"

	"meumanga/internal/domain"
)

const libraryIndexSchema = `
CREATE TABLE IF NOT EXISTS library_index (
	work_key  TEXT PRIMARY KEY,
	work_name TEXT NOT NULL,
	author    TEXT NOT NULL,
	volumes   TEXT NOT NULL,
	issues    TEXT NOT NULL,
	synced_at INTEGER NOT NULL
);`

// ReplaceLibraryIndex atomically rewrites the entire library_index table from a
// fresh scan of the user's download directory.
func (s *Store) ReplaceLibraryIndex(entries []domain.LibraryIndexEntry) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck

	if _, err := tx.Exec(`DELETE FROM library_index`); err != nil {
		return err
	}
	stmt, err := tx.Prepare(`INSERT OR REPLACE INTO library_index (work_key, work_name, author, volumes, issues, synced_at) VALUES (?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()

	for _, e := range entries {
		volsJSON, err := json.Marshal(e.Volumes)
		if err != nil {
			return err
		}
		issuesJSON, err := json.Marshal(e.Issues)
		if err != nil {
			return err
		}
		if _, err := stmt.Exec(
			strings.ToLower(strings.TrimSpace(e.WorkKey)),
			e.WorkName,
			e.Author,
			string(volsJSON),
			string(issuesJSON),
			e.SyncedAt.Unix(),
		); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// LookupLibraryIndex finds a synced work matching any of the candidate keys.
func (s *Store) LookupLibraryIndex(keys ...string) (domain.LibraryIndexEntry, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	for _, raw := range keys {
		k := strings.ToLower(strings.TrimSpace(raw))
		if k == "" {
			continue
		}
		var e domain.LibraryIndexEntry
		var volsJSON, issuesJSON string
		var syncedUnix int64
		err := s.db.QueryRow(
			`SELECT work_key, work_name, author, volumes, issues, synced_at FROM library_index WHERE work_key = ?`,
			k,
		).Scan(&e.WorkKey, &e.WorkName, &e.Author, &volsJSON, &issuesJSON, &syncedUnix)
		if err != nil {
			continue
		}
		_ = json.Unmarshal([]byte(volsJSON), &e.Volumes)
		_ = json.Unmarshal([]byte(issuesJSON), &e.Issues)
		if syncedUnix > 0 {
			e.SyncedAt = time.Unix(syncedUnix, 0)
		}
		if e.Volumes == nil {
			e.Volumes = []string{}
		}
		if e.Issues == nil {
			e.Issues = []string{}
		}
		return e, true, nil
	}
	return domain.LibraryIndexEntry{}, false, nil
}

// ListLibraryIndex returns every synced work stored in SQLite, sorted by work name.
func (s *Store) ListLibraryIndex() ([]domain.LibraryIndexEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rows, err := s.db.Query(
		`SELECT work_key, work_name, author, volumes, issues, synced_at FROM library_index ORDER BY LOWER(work_name) ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []domain.LibraryIndexEntry{}
	for rows.Next() {
		var e domain.LibraryIndexEntry
		var volsJSON, issuesJSON string
		var syncedUnix int64
		if err := rows.Scan(&e.WorkKey, &e.WorkName, &e.Author, &volsJSON, &issuesJSON, &syncedUnix); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(volsJSON), &e.Volumes)
		_ = json.Unmarshal([]byte(issuesJSON), &e.Issues)
		if syncedUnix > 0 {
			e.SyncedAt = time.Unix(syncedUnix, 0)
		}
		if e.Volumes == nil {
			e.Volumes = []string{}
		}
		if e.Issues == nil {
			e.Issues = []string{}
		}
		out = append(out, e)
	}
	return out, rows.Err()
}
