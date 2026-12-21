# MangaDex

Official public REST API (`https://api.mangadex.org`). Adapter:
`app/backend/internal/adapter/mangadex`.

No cookies, no browser automation, no Cloudflare, and no captchas are required.

## Endpoints Used

### Search

```
GET /manga?title=<q>&limit=20&order[relevance]=desc
    &includes[]=cover_art&includes[]=author&includes[]=artist
    &contentRating[]=safe&contentRating[]=suggestive&contentRating[]=erotica
```

Maps each item to `domain.Manga`:
- Display title prefers `pt-br` → `en` → `ja-ro` → `ja`.
- Folder title (`TitleEN`) prefers `title.en` → `altTitles` (`en`) → display title.
- Authors & artists extracted from `relationships`.
- Description prefers `pt-br` → `en`.
- Tags extracted from `attributes.tags` (`pt-br` → `en`).
- Cover thumbnail: `https://uploads.mangadex.org/covers/<id>/<fileName>.256.jpg`.

### Manga Detail & Chapters

```
GET /manga/<id>?includes[]=cover_art&includes[]=author&includes[]=artist
GET /manga/<id>/feed?translatedLanguage[]=pt-br&order[volume]=asc&order[chapter]=asc&limit=100&offset=<n>
```

- Automatically falls back to `translatedLanguage[]=en` if no `pt-br` chapters
  are available.
- Skips external, unavailable, or 0-page chapters.
- Deduplicates multiple scanlation groups for the same chapter number by keeping
  the release with the most pages.
- Preserves native volume grouping as `"Volume <number>"`.

### Download Chapter Pages

```
GET /at-home/server/<chapterId>
```

Downloads images directly from `<baseUrl>/data/<hash>/<filename>` (falling back
to `/data-saver/` if `data` is empty) using up to **2 concurrent page workers**
and automatic retry (up to 3 attempts) on transient errors or HTTP 429.

## Concurrency & Retry Strategy

- **Volume mode:** up to **3 chapters in parallel** (`maxWorkers = 3`), with no
  artificial delay between chapters or volumes.
- **Chapter mode:** sequential (`1` at a time), optional delay via
  `MM_CHAPTER_DELAY_MS` (default `0`).
- **Smart retry:** HTTP **`429`** waits **`30s`** before retrying; other errors
  wait **`20s`** (up to 2 extra retries = 3 attempts total).
- **Deferred pass:** chapters that fail all 3 attempts are retried once more
  sequentially after the main queue completes (following a `20s` pause).
