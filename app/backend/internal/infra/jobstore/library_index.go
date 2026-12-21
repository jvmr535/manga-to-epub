package jobstore

import (
	"encoding/json"
	"strings"
	"time"

	"manga-to-epub/internal/domain"
)

const libraryIndexSchema = `
CREATE TABLE IF NOT EXISTS library_index (
	work_key     TEXT PRIMARY KEY,
	work_name    TEXT NOT NULL,
	author       TEXT NOT NULL,
	volumes      TEXT NOT NULL,
	issues       TEXT NOT NULL,
	formats      TEXT NOT NULL DEFAULT '[]',
	epub_volumes TEXT NOT NULL DEFAULT '[]',
	pdf_volumes  TEXT NOT NULL DEFAULT '[]',
	epub_issues     TEXT NOT NULL DEFAULT '[]',
	pdf_issues      TEXT NOT NULL DEFAULT '[]',
	volume_chapters TEXT NOT NULL DEFAULT '{}',
	synced_at       INTEGER NOT NULL
);`

func ensureSlice(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func marshalStringSlice(s []string) (string, error) {
	b, err := json.Marshal(ensureSlice(s))
	return string(b), err
}

func unmarshalStringSlice(raw string) []string {
	var out []string
	_ = json.Unmarshal([]byte(raw), &out)
	return ensureSlice(out)
}

func marshalVolumeChapters(m map[string][]string) (string, error) {
	if m == nil {
		return "{}", nil
	}
	b, err := json.Marshal(m)
	return string(b), err
}

func unmarshalVolumeChapters(raw string) map[string][]string {
	out := map[string][]string{}
	if raw == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	if out == nil {
		return map[string][]string{}
	}
	return out
}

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
	stmt, err := tx.Prepare(`INSERT OR REPLACE INTO library_index (
		work_key, work_name, author, volumes, issues,
		formats, epub_volumes, pdf_volumes, epub_issues, pdf_issues, volume_chapters, synced_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()

	for _, e := range entries {
		volsJSON, err := marshalStringSlice(e.Volumes)
		if err != nil {
			return err
		}
		issuesJSON, err := marshalStringSlice(e.Issues)
		if err != nil {
			return err
		}
		formatsJSON, err := marshalStringSlice(e.Formats)
		if err != nil {
			return err
		}
		epubVolsJSON, err := marshalStringSlice(e.EpubVolumes)
		if err != nil {
			return err
		}
		pdfVolsJSON, err := marshalStringSlice(e.PdfVolumes)
		if err != nil {
			return err
		}
		epubIssuesJSON, err := marshalStringSlice(e.EpubIssues)
		if err != nil {
			return err
		}
		pdfIssuesJSON, err := marshalStringSlice(e.PdfIssues)
		if err != nil {
			return err
		}
		volChapsJSON, err := marshalVolumeChapters(e.VolumeChapters)
		if err != nil {
			return err
		}
		if _, err := stmt.Exec(
			strings.ToLower(strings.TrimSpace(e.WorkKey)),
			e.WorkName,
			e.Author,
			volsJSON,
			issuesJSON,
			formatsJSON,
			epubVolsJSON,
			pdfVolsJSON,
			epubIssuesJSON,
			pdfIssuesJSON,
			volChapsJSON,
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
		var volsJSON, issuesJSON, formatsJSON, epubVolsJSON, pdfVolsJSON, epubIssuesJSON, pdfIssuesJSON, volChapsJSON string
		var syncedUnix int64
		err := s.db.QueryRow(
			`SELECT work_key, work_name, author, volumes, issues,
			        formats, epub_volumes, pdf_volumes, epub_issues, pdf_issues, volume_chapters, synced_at
			   FROM library_index WHERE work_key = ?`,
			k,
		).Scan(
			&e.WorkKey, &e.WorkName, &e.Author, &volsJSON, &issuesJSON,
			&formatsJSON, &epubVolsJSON, &pdfVolsJSON, &epubIssuesJSON, &pdfIssuesJSON, &volChapsJSON, &syncedUnix,
		)
		if err != nil {
			continue
		}
		e.Volumes = unmarshalStringSlice(volsJSON)
		e.Issues = unmarshalStringSlice(issuesJSON)
		e.Formats = unmarshalStringSlice(formatsJSON)
		e.EpubVolumes = unmarshalStringSlice(epubVolsJSON)
		e.PdfVolumes = unmarshalStringSlice(pdfVolsJSON)
		e.EpubIssues = unmarshalStringSlice(epubIssuesJSON)
		e.PdfIssues = unmarshalStringSlice(pdfIssuesJSON)
		e.VolumeChapters = unmarshalVolumeChapters(volChapsJSON)
		if syncedUnix > 0 {
			e.SyncedAt = time.Unix(syncedUnix, 0)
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
		`SELECT work_key, work_name, author, volumes, issues,
		        formats, epub_volumes, pdf_volumes, epub_issues, pdf_issues, volume_chapters, synced_at
		   FROM library_index ORDER BY LOWER(work_name) ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []domain.LibraryIndexEntry{}
	for rows.Next() {
		var e domain.LibraryIndexEntry
		var volsJSON, issuesJSON, formatsJSON, epubVolsJSON, pdfVolsJSON, epubIssuesJSON, pdfIssuesJSON, volChapsJSON string
		var syncedUnix int64
		if err := rows.Scan(
			&e.WorkKey, &e.WorkName, &e.Author, &volsJSON, &issuesJSON,
			&formatsJSON, &epubVolsJSON, &pdfVolsJSON, &epubIssuesJSON, &pdfIssuesJSON, &volChapsJSON, &syncedUnix,
		); err != nil {
			return nil, err
		}
		e.Volumes = unmarshalStringSlice(volsJSON)
		e.Issues = unmarshalStringSlice(issuesJSON)
		e.Formats = unmarshalStringSlice(formatsJSON)
		e.EpubVolumes = unmarshalStringSlice(epubVolsJSON)
		e.PdfVolumes = unmarshalStringSlice(pdfVolsJSON)
		e.EpubIssues = unmarshalStringSlice(epubIssuesJSON)
		e.PdfIssues = unmarshalStringSlice(pdfIssuesJSON)
		e.VolumeChapters = unmarshalVolumeChapters(volChapsJSON)
		if syncedUnix > 0 {
			e.SyncedAt = time.Unix(syncedUnix, 0)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}
