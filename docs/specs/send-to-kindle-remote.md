# Spec: Send to Kindle (Remote via SMTP)

> **Status:** Draft  
> **Scope:** Send generated `.epub` files from **Hanko Press** directly to a user's `@kindle.com` address via SMTP.

---

## 1. Goals & Non-Goals

### Goals
- Send one or more existing `.epub` files (from `/pasta` Library or `/downloads`) to the user's Amazon **Send to Kindle** email address.
- Reuse the local SQLite `kv` store (`usecase.SettingsKV`) to persist SMTP settings and credentials without exposing secrets back over HTTP.
- Provide clear pre-flight validation (file existence, size limit warning/check, configuration completeness).
- Optionally downscale/re-encode oversized EPUBs using existing `golang.org/x/image/draw` / `infra/imageconv` utilities so large manga volumes fit under email provider limits.
- Stream progress/results cleanly or return synchronous structured feedback with actionable pt-BR error messages.

### Non-Goals
- Automating **Send to Kindle for Web** (`amazon.com/sendtokindle`, 200 MB limit). It has no public official API and requires session cookies/CAPTCHA handling.
- Receiving or polling Amazon conversion-status emails.
- Storing credentials in plain-text config files inside the repository.

---

## 2. Constraints & Amazon Requirements

| Constraint | Detail |
| --- | --- |
| **Approved sender** | The `From` address must be listed in Amazon's *Approved Personal Document E-mail List*. |
| **Accepted format** | EPUB 3 is accepted natively; Amazon converts it to AZW3/KFX on their cloud. |
| **Image compatibility** | JPEG/PNG pages convert most reliably; WebP inside EPUB should be flagged or converted when optimizing. |
| **Size limit** | Base64 MIME encoding adds ~33% overhead. Most SMTP relays reject messages above **25 MB** raw (~**18 MB** `.epub`). Default configurable cap: `maxAttachmentMB = 18` (warning) / `25` (hard reject unless relay allows more). |
| **Auth** | Gmail / iCloud / Outlook require an *App Password* or SMTP token; never recommend the main account password in UI copy. |

---

## 3. Architecture & Layer Changes

Dependencies follow inward-only Clean Architecture rules defined in [`docs/architecture.md`](../architecture.md).

### 3.1 `domain` (`internal/domain/kindle.go` & `errors.go`)
```go
package domain

import "context"

// KindleSMTPConfig holds persisted settings for remote email delivery.
type KindleSMTPConfig struct {
	KindleEmail string `json:"kindleEmail"` // recipient: name@kindle.com
	FromEmail   string `json:"fromEmail"`   // approved Amazon sender
	SMTPHost    string `json:"smtpHost"`    // e.g. smtp.gmail.com
	SMTPPort    int    `json:"smtpPort"`    // e.g. 587 (STARTTLS) or 465 (TLS)
	SMTPUser    string `json:"smtpUser"`
	Security    string `json:"security"`    // "starttls" | "tls" | "none"
	MaxFileMB   int    `json:"maxFileMB"`   // default 18 (raw EPUB size before Base64)
}

// KindleSMTPStatus is returned to the UI without exposing the password.
type KindleSMTPStatus struct {
	KindleSMTPConfig
	PasswordConfigured bool `json:"passwordConfigured"`
}

// KindleSendRequest represents a single remote delivery request.
type KindleSendRequest struct {
	FilePaths []string `json:"filePaths"` // absolute paths within DownloadRoot
	Optimize  bool     `json:"optimize"`  // optional JPEG re-encode / resize if oversized
}

// KindleSendItemResult reports per-file outcome.
type KindleSendItemResult struct {
	FilePath  string `json:"filePath"`
	FileName  string `json:"fileName"`
	SizeBytes int64  `json:"sizeBytes"`
	SentBytes int64  `json:"sentBytes,omitempty"`
	Optimized bool   `json:"optimized,omitempty"`
	Status    string `json:"status"` // "sent" | "failed" | "skipped_too_large"
	Error     string `json:"error,omitempty"`
}

// EmailSender sends an attachment over SMTP.
type EmailSender interface {
	Send(ctx context.Context, cfg KindleSMTPConfig, password string, filePath string, displayName string) error
}
```

New sentinel errors in `internal/domain/errors.go`:
- `ErrKindleNotConfigured`: `"Kindle (SMTP) não configurado — preencha o e-mail @kindle.com e os dados SMTP"`
- `ErrKindleFileTooLarge`: `"arquivo excede o limite de envio por e-mail"`
- `ErrKindleInvalidPath`: `"caminho de arquivo inválido ou fora da pasta de downloads"`

### 3.2 `usecase` (`internal/usecase/kindle_remote.go` & `settings.go`)
- Add SQLite `kv` keys in `usecase/settings.go`:
  - `kindle_smtp_config` (JSON of `domain.KindleSMTPConfig`)
  - `kindle_smtp_password` (string, same pattern as `comickz_token`)
- Methods on `Settings`:
  - `KindleSMTPConfig() domain.KindleSMTPConfig`
  - `SetKindleSMTPConfig(cfg domain.KindleSMTPConfig) error`
  - `KindleSMTPPassword() string`
  - `SetKindleSMTPPassword(pw string) error`
- New `KindleRemote` use case:
  - `Status() domain.KindleSMTPStatus`
  - `TestConnection(ctx context.Context) error` (connect + auth + quit without sending a file)
  - `SendFiles(ctx context.Context, req domain.KindleSendRequest) ([]domain.KindleSendItemResult, error)`
    1. Validate config and password exist.
    2. Validate each `filePath`:
       - Must exist, be a regular `.epub` file.
       - Must resolve cleanly inside `DownloadRoot` (prevent path traversal).
    3. Check file size against `cfg.MaxFileMB * 1024 * 1024`.
       - If oversized and `req.Optimize == true`, invoke optional optimizer to write a temporary compressed `.epub` copy in `os.TempDir()` (deleted via `defer os.Remove`).
       - If still oversized, mark item `skipped_too_large` without failing the rest of the batch.
    4. Call `EmailSender.Send(ctx, cfg, password, targetPath, displayName)`.
    5. Respect `ctx` cancellation between files.

### 3.3 `infra/kindle` (`internal/infra/kindle/smtp.go`)
- Pure Go stdlib implementation (`net`, `net/smtp`, `crypto/tls`, `encoding/base64`, `mime/multipart`, `net/textproto`).
- Support:
  - `starttls` (default port `587`): dial with `net.Dialer.DialContext`, `smtp.NewClient`, `StartTLS`, `Auth`, `Mail`/`Rcpt`/`Data`.
  - `tls` (implicit TLS, port `465`): `tls.Dialer.DialContext`.
  - `none` (local test relays / `httptest` mock servers only).
- MIME headers:
  - `Subject`: blank or `convert` (optional; Amazon keeps filename as title if omitted; avoid non-ASCII issues with RFC 2047 encoding).
  - `Content-Type: application/epub+zip; name="..."`
  - `Content-Disposition: attachment; filename="..."`
  - `Content-Transfer-Encoding: base64` (76-char line wrapping per RFC 2045).
- Timeout: wrap dial/read/write deadlines from `ctx`.

### 3.4 Optional Size Optimizer (`internal/infra/kindle/optimize.go`)
- Reads source `.epub` zip archive, keeps `mimetype` uncompressed at entry 0 and all XML metadata intact.
- For each image entry (`OEBPS/images/*`):
  - If `webp`, `png`, or `jpeg`, decode and re-encode as JPEG (quality `78–82`, max width `1264px` or `1440px` matching Kindle Paperwhite/Colorsoft DPI) using existing `golang.org/x/image/draw` + `image/jpeg`.
  - Keep original image if re-encoded size is not smaller.
- Updates manifest `media-type` and image href extensions only when converting PNG/WebP → JPEG, preserving EPUB 3 validity.
- Outputs to a temp file; never overwrites the original EPUB in `DownloadRoot`.

---

## 4. HTTP API (`internal/infra/httpapi`)

| Method | Path | Request / Response | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/kindle/smtp` | → `domain.KindleSMTPStatus` | Read config (`passwordConfigured: bool`, never returns password) |
| `PUT` | `/api/kindle/smtp` | `{...config, password?: string}` → `domain.KindleSMTPStatus` | Save config; if `password` is omitted/empty, preserve existing password unless `clearPassword: true` |
| `POST` | `/api/kindle/smtp/test` | → `{ok: bool, error?: string}` | Verify SMTP handshake and credentials |
| `POST` | `/api/kindle/send/remote` | `domain.KindleSendRequest` → `{results: KindleSendItemResult[]}` | Send one or more `.epub` files remotely |

### Security Checks
- Reject any `filePath` outside `DownloadRoot` (`filepath.EvalSymlinks` + prefix check).
- Never log `password` or return it in JSON responses.
- Keep endpoint bound to local server (`:8080`) with existing CORS rules.

---

## 5. Frontend Changes

### 5.1 API Client (`src/api/client.ts`)
Add matching TypeScript interfaces and helpers:
- `getKindleSMTP()`, `saveKindleSMTP(payload)`, `testKindleSMTP()`
- `sendKindleRemote(filePaths: string[], optimize?: boolean)`

### 5.2 Configuration UI (Modal or Settings Section)
Fields with pt-BR labels:
- **E-mail do Kindle** (`@kindle.com`)
- **E-mail remetente (aprovado na Amazon)**
- **Servidor SMTP** + preset quick-fill buttons (`Gmail`, `Outlook`, `iCloud`, `Outro`)
- **Porta** / **Segurança** (`STARTTLS` / `TLS`)
- **Usuário SMTP**
- **Senha de app SMTP** (masked input showing `Configurada` badge when already saved)
- **Limite por arquivo (MB)** (default `18`)
- Action buttons: **`Testar conexão`** and **`Salvar`**
- Short inline helper note reminding the user to whitelist the sender in Amazon's *Gerenciar seu conteúdo e dispositivos*.

### 5.3 Action Buttons
- **`/pasta` (Biblioteca):** add **`Enviar p/ Kindle`** action per volume/issue (and optional multi-select batch send).
- **`/downloads`:** add **`Enviar p/ Kindle`** on completed volume/issue cards.
- If a file exceeds `MaxFileMB`, show a clear dialog offering:
  - **`Otimizar e enviar`** (runs with `optimize: true`)
  - **`Cancelar`**

---

## 6. Testing Strategy

Follow [`docs/testing.md`](../testing.md) — fast, hermetic, no live internet:
- **`infra/kindle/smtp_test.go`:** spin up an in-process mock TCP SMTP server via `net.Listen("tcp", "127.0.0.1:0")` asserting `EHLO`, `AUTH`, `MAIL FROM`, `RCPT TO`, `DATA`, Base64 attachment decoding, and context cancellation.
- **`infra/kindle/optimize_test.go`:** build a tiny synthetic EPUB in `t.TempDir()`, run optimizer, verify `mimetype` is entry 0 uncompressed, images are resized/re-encoded, and archive stays valid.
- **`usecase/kindle_remote_test.go`:** mock `EmailSender`, test path traversal rejection, oversized file skip vs optimize retry, missing config error, and partial batch failure reporting.
- Run `go test -race ./internal/...` and `make check`.

---

## 7. Rollout Checklist

- [ ] Add `domain` types and sentinel errors.
- [ ] Extend `usecase.Settings` with `kindle_smtp_config` and `kindle_smtp_password`.
- [ ] Implement `infra/kindle/smtp.go` + unit tests.
- [ ] Implement `usecase/kindle_remote.go` + unit tests.
- [ ] Wire dependencies in `cmd/server/main.go` and routes in `infra/httpapi/server.go`.
- [ ] Add frontend API helpers, SMTP settings UI, and send buttons in `/pasta` and `/downloads`.
- [ ] (Phase 2) Add `infra/kindle/optimize.go` for volumes larger than `18 MB`.
