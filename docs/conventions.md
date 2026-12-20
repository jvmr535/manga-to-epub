# Conventions

## Language

- **Code, identifiers, docs, commits:** English.
- **UI strings & short explanatory comments:** pt-BR.

## Markdown

- Keep every `.md` file concise and well-structured (≤ 400 lines).

## Go (backend)

- Idiomatic Go (`gofmt` clean via `make fmt`).
- Respect Clean Architecture boundaries:
  - `domain` imports only the standard library.
  - `usecase` depends on `domain` (and pure infrastructure helpers where
    explicitly wired, such as `infra/epub`).
  - Site-specific API logic lives exclusively inside `internal/adapter/<site>`.
- Wire all dependencies in `cmd/server/main.go`.
- Wrap errors with context (`fmt.Errorf("...: %w", err)`).
- Always accept `ctx context.Context` as the first argument of IO methods and
  honor cancellation.
- Guard shared state with mutexes/channels and verify concurrency with
  `go test -race`.

## TypeScript / React (frontend)

- TanStack Start file-based routes under `src/routes`.
- Shared components in `src/components`, API types/client in `src/api/client.ts`.
- Keep frontend API types strictly aligned with [architecture.md](architecture.md).
- Style with Tailwind CSS following the manga-editorial palette
  (`#0b0a0d` ink, `#f6f0e4` washi paper, `#e0483e` hanko red).
- Run `bun run tsc --noEmit` (`make check`) to verify types.

## EPUB & File Naming

- Volume mode: `<MANGA TITLE> VOL.XX - <Author>.epub`
- Chapter mode: `<MANGA TITLE> CAP.XX - <Author>.epub`
- Default reading direction: `ltr` (left → right), configurable to `rtl`.
- Archive directory: `<DownloadRoot>/<Author>/<BookTitle>/<BookTitle> - <Author>.epub`.

## Testing

- Unit tests must be fast and hermetic using `httptest.Server` and `t.TempDir()`.
- Run `go test -race ./internal/...` for all concurrent download/adapter logic.
- See [testing.md](testing.md) for details.
