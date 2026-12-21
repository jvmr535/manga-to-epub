# Architecture

**Mangá to EPUB** is a local, single-user web application that downloads manga
from the official **MangaDex REST API** and builds **EPUB 3 fixed-layout** files
with full Calibre-compatible metadata and folder organization.

The backend is a Go service following **Clean Architecture**; the frontend is a
React 19 / TanStack Start SPA.

## Layers

Dependencies point inward only. Inner layers never import outer ones.

```
domain      Entities + ports (interfaces). Stdlib only.
usecase     Application logic (Library, Downloader, EpubGenerator, Settings, Editors).
adapter     Site adapters (currently adapter/mangadex) + registry.
infra       IO: epub (EPUB 3 builder), storage (disk layout), jobstore (SQLite),
            imageconv, dialog, httpapi (REST + SSE).
cmd/server  Composition root — wires dependencies and starts the HTTP server.
```

- **`domain`** — `Manga`, `Chapter`, `Page`, `Job`, `Event`, `EpubSettings`,
  `EpubExportOptions`, `EpubResult`, `Mount`, and the `Source` port.
- **`usecase`** —
  - `Library`: search & chapter listing via the active `Source` registry.
  - `Downloader`: background job queue with hybrid pacing:
    - **Chapter mode** (`epubMode = "chapter"`): sequential (`1` at a time) with
      a **5-second** delay (`MM_CHAPTER_DELAY_MS`) between chapters.
    - **Volume mode** (`epubMode = "volume"`): chapters within the same volume
      download in **parallel** (`maxWorkers = 2`), with a **15-second** pause
      between consecutive volumes.
    - Triggers `EpubGenerator` **only after all chapters of the job complete**.
  - `EpubGenerator`: reads downloaded chapter folders in exact numeric order,
    loads/persists `metadata.json`, and writes EPUB 3 files in Calibre's layout.
  - `Settings`: persists download directory, volume format, and EPUB defaults in
    SQLite.
  - `MangaEditor` / `FolderEditor`: disk-first tree inspection and editing
    (covers, chapter ordering, page edits) without re-downloading.
- **`adapter/mangadex`** — pure `net/http` client against
  `https://api.mangadex.org` (no browser, no cookies, no Cloudflare, no captchas):
  - Fetches titles, authors, artists, descriptions, publication years, tags,
    demographics, and cover art (`includes[]=author&includes[]=artist&includes[]=cover_art`).
  - Lists chapters in `pt-br` with automatic fallback to `en`.
  - Deduplicates scanlations by keeping the version with the most pages.
  - Downloads chapter pages via `/at-home/server/{chapterId}` with up to 2
    concurrent page workers and automatic retry on transient errors / HTTP 429.
- **`infra/epub`** — pure Go stdlib EPUB 3 fixed-layout generator (`archive/zip`,
  `encoding/xml`, `image`, plus `golang.org/x/image/webp` config decoder):
  - `mimetype` stored uncompressed as the first ZIP entry (`application/epub+zip`).
  - `OEBPS/content.opf` with EPUB 3 + Calibre metadata (`dc:creator` with
    `aut`/`ill` roles, `dc:description`, `dc:date`, `dc:publisher`, `dc:subject`,
    `dc:language`, `belongs-to-collection`, `calibre:series`, `calibre:series_index`).
  - Exact viewport dimensions per page (`image.DecodeConfig`).
  - Default reading direction **`ltr`** (left → right), optional **`rtl`**.
  - `OEBPS/nav.xhtml` (EPUB 3 TOC) and `OEBPS/toc.ncx` (EPUB 2 fallback).
- **`infra/storage`** — saves downloaded chapter pages and scans the library
  directory.
- **`infra/jobstore`** — SQLite persistence (`~/.meumanga/meumanga.db`) for jobs,
  covers, saved mounts, and settings.
- **`infra/httpapi`** — REST + SSE API on `:8080`.

## Calibre Archiving Layout

Generated EPUBs are archived under the configured download root using Calibre's
exact folder convention and the requested filename pattern:

```text
<DownloadRoot>/
└── <Author>/
    └── <Work Title (EN)>/
        ├── Volumes/
        │   └── <MANGA TITLE> VOL.01 - <Author>.epub
        └── Issues/
            └── <MANGA TITLE> CAP.01 - <Author>.epub
```

Raw chapter images remain in `<DownloadRoot>/<Manga Title>/` alongside a
`metadata.json` sidecar so future exports from **Biblioteca** preserve full
Calibre metadata.

## HTTP + SSE API (`:8080`)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | `{status, source:"mangadex", session:{valid:true,...}, block:null}` |
| GET | `/api/sources` | `[{id:"mangadex", name:"MangaDex"}]` |
| GET | `/api/search?source=mangadex&q=` | Normalized manga list with covers & metadata |
| GET | `/api/manga/{source}/{slug}/chapters` | `{manga, chapters}` (`pt-br` or `en` fallback) |
| POST | `/api/downloads` | Enqueue download `{source, slug, title, chapters/volumes, epubMode, epubDirection, metadata}` |
| GET | `/api/downloads` | List jobs |
| DELETE | `/api/downloads` | Clear finished job history |
| GET | `/api/downloads/{id}` | Job detail & per-chapter status |
| DELETE | `/api/downloads/{id}` | Cancel running job |
| POST | `/api/downloads/{id}/retry` | Retry incomplete chapters in the same job |
| POST | `/api/downloads/{id}/remove` | Remove job from history |
| POST | `/api/downloads/{id}/epub` | Export EPUB(s) on demand for a job |
| POST | `/api/folder/epub` | Export EPUB(s) on demand for a manga folder |
| GET | `/api/folder/library` | List manga folders in the central library |
| GET/PUT | `/api/settings` | Read/update download dir and EPUB defaults |
| GET/PUT/DELETE | `/api/mounts` | Manage saved volume mounts |
| GET | `/api/events` | SSE stream: `progress`, `chapter_start`, `chapter_done`, `job_done`, `epub_done`, `error` |

## Frontend

React 19 + TanStack Start SPA (`:3000`) with a manga-editorial visual identity
(*sumi* ink `#0b0a0d`, *washi* cream `#f6f0e4`, *hanko* vermilion `#e0483e`):

- **`/`** — Manga-panel hero & live cover-art search grid.
- **`/obra/$source/$slug`** — Chapter selection, volume builder, EPUB mode &
  reading direction (`ltr` default / `rtl`).
- **`/downloads`** — Live active download banner, real-time error panel, volume
  selection checkboxes (`Selecionar todos` + individual volume checkboxes),
  `Baixar selecionados` / `Baixar todos`, and on-demand EPUB export.
- **`/montagens`** — Saved volume assemblies.
- **`/pasta`** — **Biblioteca** for viewing/editing downloaded works and
  exporting EPUBs directly from disk.
