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
  - Verifies metadata normalization, chapter deduplication (keeping the version
    with the most pages), native `Volume N` labeling, and concurrent page downloads.
- **`internal/infra/epub`** (`epub_test.go`):
  - Verifies valid EPUB 3 ZIP structure: `mimetype` stored uncompressed as entry 0,
    `META-INF/container.xml`, `OEBPS/content.opf`, `OEBPS/nav.xhtml`,
    `OEBPS/toc.ncx`, `OEBPS/style.css`, images, and fixed-layout XHTML pages.
  - Verifies exact viewport dimensions, cover metadata, and `ltr`/`rtl` spine
    progression direction.
  - Verifies error handling for empty books.
- **`internal/usecase`** (`epub_test.go`):
  - Writes sample pages to `t.TempDir()` and tests both **`volume`** and
    **`chapter`** export modes.
  - Verifies Calibre directory layout (`<Author>/<MANGA VOL.01>/<MANGA VOL.01 - Author>.epub`),
    metadata persistence (`metadata.json`), and automatic reuse on subsequent
    exports from **Biblioteca**.

## Conventions

- Always use `t.TempDir()` for filesystem tests.
- Never hit the live MangaDex API in default `go test` runs.
- Run `go test -race` whenever modifying concurrent download workers.
