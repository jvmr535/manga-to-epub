# Architecture

**Mangá to EPUB** is a local, single-user web application that downloads manga
from the official **MangaDex REST API** and builds **EPUB 3 fixed-layout** files
with full Calibre-compatible metadata and clean folder organization.

The backend is a Go service following **Clean Architecture**; the frontend is a
React 19 / TanStack Start SPA.

## Layers

Dependencies point inward only. Inner layers never import outer ones.

```
domain      Entities + ports (interfaces). Stdlib only.
usecase     Application logic (Library, LibrarySync, Downloader, EpubGenerator,
            Settings, Editors).
adapter     Site adapters (adapter/mangadex) + registry.
infra       IO: epub (EPUB 3 builder), storage (temp/disk helpers),
            jobstore (SQLite), imageconv, dialog, httpapi (REST + SSE).
cmd/server  Composition root — wires dependencies and starts the HTTP server.
```

- **`domain`** — `Manga` (including `TitleEN`, `Authors`, `Artists`,
  `Description`, `Tags`, `Year`, `Publisher`, `Language`), `Chapter`, `Page`,
  `Job`, `Event`, `EpubSettings`, `EpubExportOptions`, `EpubResult`,
  `LibraryIndexEntry`, `LibrarySyncSummary`, `LibraryWorkStatus`, `Mount`, and
  the `Source` port.
- **`usecase`** —
  - `Library`: search & chapter listing via the active `Source` registry.
  - `Downloader`: background job queue with:
    - **Volume mode**: up to **`3` parallel chapter workers** (`maxWorkers = 3`),
      no artificial delay between chapters or volumes (`volumeDelay = 0`,
      `MM_CHAPTER_DELAY_MS = 0`).
    - **Chapter mode**: sequential (`1` at a time), optional delay via
      `MM_CHAPTER_DELAY_MS`.
    - **Smart retry**: HTTP **`429`** waits **`30s`**; other errors wait
      **`20s`** (up to `maxChapterRetries = 2`, i.e., 3 attempts total).
    - **Deferred final pass**: chapters that still fail after 3 attempts are
      placed in a deferred list and retried sequentially after the main queue
      finishes (following a `20s` pause).
    - Generates EPUBs **only after all chapters finish**, then automatically
      removes the temporary raw image folders (`CleanupTempVolume` /
      `CleanupTempLoose` / `removeMangaRootIfEmpty`).
  - `EpubGenerator`: reads chapter folders in exact numeric order, embeds
    Calibre metadata, and writes EPUB 3 files into
    `<DownloadRoot>/<Author>/<Work (EN)>/{Volumes,Issues}/*.epub`.
  - `LibrarySync`: walks `<DownloadRoot>/<Author>/<Work>/{Volumes,Issues}/*.epub`
    strictly in that folder precedence order and atomically rewrites the
    `library_index` table in SQLite. Page loads read **only from SQLite**.
  - `Settings`: persists download directory and EPUB defaults in SQLite.
  - `MangaEditor` / `FolderEditor`: disk-first editing tools.
- **`adapter/mangadex`** — pure `net/http` client against
  `https://api.mangadex.org`:
  - Requests `includes[]=author&includes[]=artist&includes[]=cover_art` for full
    metadata and extracts `TitleEN` from `title.en` / `altTitles`.
  - Lists chapters in `pt-br` with automatic fallback to `en`.
  - Deduplicates scanlations by keeping the version with the most pages.
  - Downloads chapter pages via `/at-home/server/{chapterId}` with up to **2
    concurrent page workers** and automatic retry on transient errors / HTTP 429.
- **`infra/epub`** — pure Go stdlib EPUB 3 fixed-layout generator (`archive/zip`,
  `encoding/xml`, `image`, plus `golang.org/x/image/webp` config decoder):
  - `mimetype` stored uncompressed as entry 0 (`application/epub+zip`).
  - `OEBPS/content.opf` with EPUB 3 + Calibre metadata (`dc:creator` with
    `aut`/`ill`, `dc:description`, `dc:date`, `dc:publisher`, `dc:subject`,
    `dc:language`, `belongs-to-collection`, `calibre:series`, `calibre:series_index`).
  - Exact viewport dimensions per page (`image.DecodeConfig`).
  - Default reading direction **`ltr`** (left → right), optional **`rtl`**.
  - `OEBPS/nav.xhtml` (EPUB 3 TOC) and `OEBPS/toc.ncx` (EPUB 2 fallback).
- **`infra/jobstore`** — SQLite persistence (`~/.meumanga/meumanga.db`) storing:
  - `jobs` & `covers` (download history & per-chapter status)
  - `mounts` (saved volume assemblies)
  - `library_index` (synced EPUB inventory per work)
  - `cover_edits` (original cover archive)
  - `kv` (settings & preferences)
- **`infra/httpapi`** — REST + SSE API on `:8080`.

## Archiving Layout

```text
<DownloadRoot>/
└── <Author>/
    └── <Work Title (EN)>/
        ├── Volumes/
        │   └── <MANGA TITLE> VOL.01 - <Author>.epub
        └── Issues/
            └── <MANGA TITLE> CAP.01 - <Author>.epub
```

Temporary raw image folders are automatically deleted once each volume or
loose-chapter EPUB is successfully created. If a download fails before EPUB
generation, temporary files remain on disk so retry/resume avoids re-downloading
completed chapters.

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
| GET | `/api/library` | List all synced EPUB works from SQLite |
| POST | `/api/library/sync` | Re-scan download root and rewrite SQLite `library_index` |
| GET | `/api/library/status?title=&titleEn=` | Get synced volumes/issues for one work from SQLite |
| GET/PUT | `/api/settings` | Read/update download dir and EPUB defaults |
| GET/PUT/DELETE | `/api/mounts` | Manage saved volume mounts |
| GET | `/api/events` | SSE stream: `progress`, `chapter_start`, `chapter_done`, `job_done`, `epub_done`, `error` |

## Frontend

React 19 + TanStack Start SPA (`:3000`) with a manga-editorial visual identity
(*sumi* ink `#0b0a0d`, *washi* paper `#f6f0e4`, *hanko* vermilion `#e0483e`):

- **`/`** — Manga-panel hero & live cover-art search grid (*tankōbon* cards).
- **`/obra/$source/$slug`** — Chapter list, SQLite download status badge +
  `Sincronizar pasta`, `VolumeBuilder` (accurately counts official volumes and
  true loose chapters `!c.volume`, with one-click `Baixar N capítulos avulsos (Issues)`),
  and EPUB mode/direction (`ltr` default / `rtl`).
- **`/downloads`** — Live active download banner (with clickable manga link),
  real-time error panel, volume selection checkboxes (`Selecionar todos` +
  individual checkboxes + `Baixar selecionados` / `Baixar todos`), accurate
  per-volume badges (**`Baixando`**, **`Na fila`**, **`Baixado`**, **`Erro`**
  with red ring), `Sincronizar` button, and on-demand EPUB export.
- **`/montagens`** — Saved volume assemblies (stored in SQLite `mounts`).
- **`/pasta`** — **Biblioteca** displaying synced EPUB works from SQLite,
  with `Sincronizar biblioteca`, search by work/author, folder switcher, and
  automatic missing-volume gap detection (`Faltando: VOL. 3, 4, 5`).
