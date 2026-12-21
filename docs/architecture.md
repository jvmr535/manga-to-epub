# Architecture

**Hanko Press** is a local, single-user web application that downloads manga
from multiple HTTP sources (**MangaDex** and **ComickZ**) and builds **EPUB 3
fixed-layout** files with full Calibre-compatible metadata and clean folder
organization.

The backend is a Go service following **Clean Architecture**; the frontend is a
React 19 / TanStack Start SPA.

## High-Level Flow

```mermaid
flowchart LR
    UI["React SPA (:3000)"] --> API["Go HTTP/SSE API (:8080)"]
    API --> LIB["Library Usecase"]
    API --> DL["Downloader Usecase"]
    API --> SYNC["LibrarySync Usecase"]
    API --> IMG["/api/image Proxy"]

    LIB --> REG["Source Registry"]
    DL --> REG
    REG --> MD["adapter/mangadex"]
    REG --> CZ["adapter/comickz"]

    DL --> EPUB["infra/epub (EPUB 3)"]
    EPUB --> FS["<DownloadRoot>/<Author>/<Work>/{Volumes,Issues}/*.epub"]
    SYNC --> FS
    SYNC --> DB[("SQLite (~/.manga-to-epub/manga-to-epub.db)")]
    DL --> DB
    API --> DB
```

## Layers

Dependencies point inward only. Inner layers never import outer ones.

```text
domain      Entities + ports (interfaces). Stdlib only.
usecase     Application logic (Library, LibrarySync, Downloader, EpubGenerator,
            Settings, Editors).
adapter     Site adapters (adapter/mangadex, adapter/comickz) + registry.
infra       IO: epub (EPUB 3 builder), storage (temp/disk helpers),
            jobstore (SQLite), imageconv, dialog, httpapi (REST + SSE).
cmd/server  Composition root — wires dependencies and starts the HTTP server.
```

- **`domain`** — `Manga` (including `TitleEN`, `Authors`, `Artists`,
  `Description`, `Tags`, `Year`, `Publisher`, `Language`), `Chapter`, `Page`,
  `Job`, `Event`, `EpubSettings`, `EpubExportOptions`, `EpubResult`,
  `LibraryIndexEntry`, `LibrarySyncSummary`, `LibraryWorkStatus`, `Mount`,
  language context helpers (`WithLang` / `LangFromContext`), and the `Source`
  port (`Info`, `Search`, `Chapters`, `DownloadChapter`).
- **`usecase`** —
  - `Library`: search & chapter listing via the active `Source` registry.
  - `Downloader`: background **FIFO job queue** (strictly one work running at
    a time; subsequent enqueues/retries stay `queued` until the active work
    completes) with:
    - **Parallel chapter workers**: up to **`3` chapters in parallel**
      (`maxWorkers = 3`) both inside volumes and for loose chapters, with no
      artificial delay between chapters or volumes (`volumeDelay = 0`,
      `MM_CHAPTER_DELAY_MS = 0`).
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
  - `Settings`: persists download directory, EPUB defaults, and optional
    provider tokens (e.g., `comickz_token`) in SQLite.
  - `MangaEditor` / `FolderEditor`: disk-first editing tools.
- **`adapter/mangadex`** — pure `net/http` client against
  `https://api.mangadex.org` (details in [`docs/sites/mangadex.md`](sites/mangadex.md)):
  - Supports `pt-br` and `en` via `domain.LangFromContext(ctx)`, with automatic
    fallback from `pt-br` to `en`.
  - Requests `includes[]=author&includes[]=artist&includes[]=cover_art` for full
    metadata and extracts `TitleEN` from `title.en` / `altTitles`.
  - Deduplicates scanlations by keeping the version with the most pages.
  - Downloads chapter pages via `/at-home/server/{chapterId}` with up to **2
    concurrent page workers**.
- **`adapter/comickz`** — pure `net/http` client against
  `https://comickz.co.uk` (details in [`docs/sites/comickz.md`](sites/comickz.md)):
  - Search via `GET /api/search?q=<query>&limit=40`, filtering by `lang_list`
    (`pt-br` or `en`).
  - Extracts rich metadata (authors, artists, genres, description, cover, year,
    status) from `<script type="application/json" id="comic-data">` on
    `GET /comic/<slug>`.
  - Paginates `GET /api/comics/<slug>/chapter-list`, deduplicates by chapter
    number (highest `up_count` / newest `updated_at`), populates `Volume` when
    `vol` is present, and falls back from `pt-br` to `en`.
  - Downloads chapters via `GET /api/comics/<slug>/<hid>-chapter-<chap>-<lang>/download`
    with `Authorization: Bearer <token>` (supplied by `tokenFn` from SQLite or
    `MM_COMICKZ_TOKEN`). Supports the JSON `images[]` response (2 concurrent
    page workers) and a `.zip` archive fallback.
- **`infra/epub`** — pure Go stdlib EPUB 3 fixed-layout generator (`archive/zip`,
  `encoding/xml`, `image`, plus `golang.org/x/image/webp` config decoder):
  - `mimetype` stored uncompressed as entry 0 (`application/epub+zip`).
  - `OEBPS/content.opf` with EPUB 3 + Calibre metadata (`dc:creator` with
    `aut`/`ill`, `dc:description`, `dc:date`, `dc:publisher`, `dc:subject`,
    `dc:language`, `belongs-to-collection`, `calibre:series`, `calibre:series_index`).
  - Exact viewport dimensions per page (`image.DecodeConfig`).
  - Default reading direction **`ltr`** (left → right), optional **`rtl`**.
  - `OEBPS/nav.xhtml` (EPUB 3 TOC) and `OEBPS/toc.ncx` (EPUB 2 fallback).
- **`infra/jobstore`** — SQLite persistence (`~/.manga-to-epub/manga-to-epub.db`) storing:
  - `jobs` & `covers` (download history & per-chapter status)
  - `mounts` (saved volume assemblies)
  - `library_index` (synced EPUB inventory per work)
  - `cover_edits` (original cover archive)
  - `kv` (settings, preferences & local tokens like `comickz_token`)
- **`infra/httpapi`** — REST + SSE API on `:8080`, including a host-restricted
  **image proxy** (`GET /api/image?source=...&url=...`) for CDNs that enforce
  hotlink `Referer` checks (such as ComickZ's `*.comicknew.pictures`).

## Adding a New Source (Adapter)

To contribute a new manga tracker/source:

1. Create `app/backend/internal/adapter/<name>/<name>.go` implementing `domain.Source`:
   - `Info() domain.SourceInfo`
   - `Search(ctx context.Context, query string) ([]domain.Manga, error)`
   - `Chapters(ctx context.Context, slug string) (domain.ChapterList, error)`
   - `DownloadChapter(ctx context.Context, ch domain.Chapter, sink domain.PageSink) error`
2. Respect `domain.LangFromContext(ctx)` (`"pt-br"` or `"en"`).
3. Add unit tests with `httptest.Server` in `<name>_test.go` (no live network calls, no hardcoded credentials).
4. Register the adapter in `app/backend/cmd/server/main.go` via `reg.Register(...)`.
5. If its CDN requires a specific `Referer` header, allow its hostname in `proxyImage` (`app/backend/internal/infra/httpapi/server.go`) and route it in `app/frontend/src/utils/img.ts`.
6. Add the source option to `SearchSource` in `app/frontend/src/api/client.ts` and the UI selectors in `index.tsx` and `obra.$source.$slug.tsx`.
7. Document its endpoints and quirks under `docs/sites/<name>.md`.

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
| GET | `/api/health` | `{status, host}` |
| GET | `/api/sources` | Registered sources (`[{id:"mangadex",...}, {id:"comickz",...}]`) |
| GET | `/api/search?source=&q=&lang=` | Normalized manga list with covers & metadata (`lang`: `pt-br` \| `en`) |
| GET | `/api/image?source=&url=` | Host-restricted image proxy (sends required `Referer` for CDNs like ComickZ) |
| GET | `/api/manga/{source}/{slug}/chapters?lang=` | `{manga, chapters}` (`pt-br` or `en` fallback) |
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
| GET/PUT | `/api/settings` | Read/update download dir, EPUB defaults, and `comickzToken` (returns only `comickzTokenConfigured: bool`) |
| GET/PUT/DELETE | `/api/mounts` | Manage saved volume mounts |
| GET | `/api/events` | SSE stream: `progress`, `chapter_start`, `chapter_done`, `job_done`, `epub_done`, `error` |

## Frontend

React 19 + TanStack Start SPA (`:3000`) with a manga-editorial visual identity
(*sumi* ink `#0b0a0d`, *washi* paper `#f6f0e4`, *hanko* vermilion `#e0483e`):

- **`/`** — Manga-panel hero, **source selector (`MangaDex` / `ComickZ`)**,
  **language selector (`PT-BR` / `EN`)**, inline ComickZ token configuration
  (stored in local SQLite), live cover-art search grid (*tankōbon* cards), and
  automatic **"Buscar no ComickZ"** fallback when a MangaDex search returns no
  results.
- **`/obra/$source/$slug`** — Chapter list, dynamic `Fonte: ...` badge,
  `PT-BR` / `EN` selector, SQLite download status badge + `Sincronizar pasta`,
  and `VolumeBuilder` (accurately counts official volumes and true loose
  chapters `!c.volume`, with one-click `Baixar N capítulos avulsos (Issues)`).
  Output is always fixed to **EPUB 3 (`ltr`)**: per-volume when downloading
  volumes, per-chapter when downloading chapters.
- **`/downloads`** — Live active download banner (with clickable manga link),
  real-time error panel, volume selection checkboxes (`Selecionar todos` +
  individual checkboxes + `Baixar selecionados` / `Baixar todos`), accurate
  per-volume badges (**`Baixando`**, **`Na fila`**, **`Baixado`**, **`Erro`**
  with red ring), `Sincronizar` button, and on-demand EPUB export.
- **`/montagens`** — Saved volume assemblies (stored in SQLite `mounts`).
- **`/pasta`** — **Biblioteca** displaying synced EPUB works from SQLite,
  with `Sincronizar biblioteca`, search by work/author, folder switcher, and
  automatic missing-volume gap detection (`Faltando: VOL. 3, 4, 5`).
