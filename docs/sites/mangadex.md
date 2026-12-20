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
- Title prefers `pt-br` → `en` → `ja-ro` → `ja`.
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

## Pacing Strategy

- **Chapter mode:** sequential (`1` chapter at a time) with a **5-second** pause
  between chapters (`MM_CHAPTER_DELAY_MS=5000`).
- **Volume mode:** chapters within the same volume download in **parallel**
  (`maxWorkers = 2`), followed by a **15-second** pause before starting the next
  volume.
