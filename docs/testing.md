# Testing

Unit tests are fast, hermetic, and never depend on external browsers, cookies, or
live network access.

## Running checks

```bash
# Backend unit tests (with race detector)
cd app/backend && go test -race -v ./internal/adapter/mangadex ./internal/infra/epub ./internal/usecase

# Backend full build
cd app/backend && go build ./...

# Frontend type-check
cd app/frontend && bun run tsc --noEmit
```

## What is tested

- **`internal/adapter/mangadex`** (`mangadex_test.go`):
  - Uses `httptest.Server` to mock `/manga`, `/manga/{id}`, `/manga/{id}/feed`,
    `/at-home/server/{chapterId}`, and image responses.
  - Verifies metadata normalization, `TitleEN`, chapter deduplication (keeping
    the version with the most pages), native `Volume N` labeling, and
    concurrent page downloads.
- **`internal/infra/epub`** (`epub_test.go`):
  - Verifies valid EPUB 3 ZIP structure: `mimetype` stored uncompressed as entry 0,
    `META-INF/container.xml`, `OEBPS/content.opf`, `OEBPS/nav.xhtml`,
    `OEBPS/toc.ncx`, `OEBPS/style.css`, images, and fixed-layout XHTML pages.
  - Verifies exact viewport dimensions, cover metadata, Calibre tags, and
    `ltr`/`rtl` spine progression direction.
  - Verifies error handling for empty books.
- **`internal/usecase`** (`epub_test.go`, `library_sync_test.go`):
  - Verifies `volume` and `chapter` export modes into
    `<Author>/<Work EN>/{Volumes,Issues}/*.epub` with exact `VOL.XX` / `CAP.XX`
    naming and `metadata.json` reuse.
  - Verifies `LibrarySync` scanning, SQLite `library_index` persistence, and
    full rewrite behavior when EPUB files are removed from disk.

## Conventions

- Always use `t.TempDir()` for filesystem and SQLite tests.
- Never hit the live MangaDex API in default `go test` runs.
- Run `go test -race` whenever modifying concurrent download workers.
