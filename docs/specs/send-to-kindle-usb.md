# Spec: Send to Kindle (USB / Plugged Device)

> **Status:** Draft  
> **Scope:** Detect a Kindle connected to the computer via USB and transfer books from **Hanko Press** to the device's `documents/` directory.

---

## 1. Goals & Non-Goals

### Goals
- Automatically detect mounted Kindle USB Mass Storage devices across **macOS**, **Linux**, and **Windows** (following the per-OS file pattern of `internal/infra/dialog/`).
- Support two explicit transfer modes:
  1. **`convert` (Native Kindle Reader):** convert `.epub` → `.azw3` (default) or `.mobi` using an external CLI installed on the user's machine (**Calibre** `ebook-convert` or **KCC** `kcc-c2e`), then copy the converted file into `documents/`.
  2. **`raw_epub` (KOReader / Custom Reader):** copy `.epub` directly into `documents/` without conversion.
- Organize transferred files cleanly inside the Kindle (`documents/<Author>/<Work>/` or flat `documents/`).
- Detect and report available tools (`ebook-convert`, `kcc-c2e`) and free disk space on the Kindle before copying.
- Handle duplicate/existing files safely (skip or overwrite option).

### Non-Goals
- Reverse-engineering proprietary KFX generation without Calibre.
- Bypassing DRM or modifying Kindle system partitions (`system/`).
- Guaranteeing zero-dependency MTP support on macOS (newer 2024+ Kindles use MTP; see Section 2 for detection/guidance strategy).

---

## 2. Platform & Kindle Constraints

| Concern | Detail |
| --- | --- |
| **Native EPUB via USB** | **Not supported** by stock Kindle firmware. Stock Kindle only reads `.azw3`, `.kfx`, `.mobi`, or `.pdf` when sideloaded via USB. Copying `.epub` directly works **only** with **KOReader**. |
| **Mass Storage detection** | Classic Kindles mount as a USB drive containing `documents/` and `system/version.txt`. |
| **MTP (2024+ Kindles)** | Newer Kindles (e.g., 12th gen Paperwhite, Colorsoft, Scribe firmware updates) use **MTP**. On **Windows** they appear in Explorer (no drive letter); on **macOS** they do not mount under `/Volumes/` without third-party tools (`openmtp` / `libmtp`). Spec surfaces a clear pt-BR warning when no Mass Storage Kindle is mounted. |
| **External converters** | Optional local binaries detected via `exec.LookPath` (plus common macOS/Windows install paths): Calibre `ebook-convert` and KCC `kcc-c2e`. |
| **Safe write** | Always write to a temp file on the target directory and rename (`*.tmp` → final name) when supported, verifying free space first. |

---

## 3. Architecture & Layer Changes

Follows Clean Architecture boundaries in [`docs/architecture.md`](../architecture.md) and the per-OS file layout of `internal/infra/dialog/`.

### 3.1 `domain` (`internal/domain/kindle_usb.go` & `errors.go`)
```go
package domain

import "context"

// KindleDevice describes a detected USB-connected Kindle.
type KindleDevice struct {
	ID         string `json:"id"`         // stable mount path
	Name       string `json:"name"`       // e.g. "Kindle"
	MountPath  string `json:"mountPath"`  // e.g. "/Volumes/Kindle" or "E:\\"
	DocsPath   string `json:"docsPath"`   // "<MountPath>/documents"
	FreeBytes  uint64 `json:"freeBytes"`
	TotalBytes uint64 `json:"totalBytes"`
	Transport  string `json:"transport"`  // "usb_mass_storage"
}

// KindleConverterInfo reports availability of optional local converters.
type KindleConverterInfo struct {
	ID        string `json:"id"`        // "calibre" | "kcc"
	Name      string `json:"name"`      // "Calibre (ebook-convert)" | "Kindle Comic Converter"
	Path      string `json:"path"`      // resolved binary path
	Available bool   `json:"available"`
}

// KindleUSBConfig holds persisted USB transfer preferences.
type KindleUSBConfig struct {
	Mode          string `json:"mode"`          // "convert" | "raw_epub"
	Converter     string `json:"converter"`     // "calibre" | "kcc"
	OutputFormat  string `json:"outputFormat"`  // "azw3" | "mobi" | "epub"
	FolderLayout  string `json:"folderLayout"`  // "author_work" | "flat"
	Overwrite     bool   `json:"overwrite"`
	CustomMount   string `json:"customMount"`   // optional manual folder fallback
}

// KindleUSBTransferRequest requests transferring files to a mounted Kindle.
type KindleUSBTransferRequest struct {
	MountPath string   `json:"mountPath"` // optional; uses first detected or CustomMount
	FilePaths []string `json:"filePaths"` // absolute paths inside DownloadRoot
	Mode      string   `json:"mode,omitempty"`
	Overwrite *bool    `json:"overwrite,omitempty"`
}

// KindleUSBItemResult reports per-file outcome.
type KindleUSBItemResult struct {
	SourcePath string `json:"sourcePath"`
	DestPath   string `json:"destPath,omitempty"`
	FileName   string `json:"fileName"`
	SizeBytes  int64  `json:"sizeBytes"`
	Format     string `json:"format"` // "azw3" | "mobi" | "epub"
	Status     string `json:"status"` // "copied" | "converted_and_copied" | "skipped_exists" | "failed"
	Error      string `json:"error,omitempty"`
}

// KindleDeviceDetector finds mounted Kindle devices on the host OS.
type KindleDeviceDetector interface {
	Detect(ctx context.Context) ([]KindleDevice, error)
}

// KindleConverter converts an .epub into a USB-readable Kindle format.
type KindleConverter interface {
	List(ctx context.Context) []KindleConverterInfo
	Convert(ctx context.Context, converterID, inputEPUB, outputFormat, outDir string) (string, error)
}
```

New sentinel errors in `internal/domain/errors.go`:
- `ErrKindleNotConnected`: `"nenhum Kindle detectado — conecte via USB ou informe a pasta manualmente"`
- `ErrKindleConverterMissing`: `"conversor não encontrado — instale o Calibre ou ative o modo KOReader (EPUB direto)"`
- `ErrKindleNoSpace`: `"espaço insuficiente no Kindle para transferir o arquivo"`

### 3.2 `infra/kindle` (Per-OS Detection & Converter)
File layout matching `internal/infra/dialog/`:
```text
internal/infra/kindle/
├── usb.go           # Shared KindleDeviceDetector helper (validates documents/ + system/version.txt)
├── usb_darwin.go    # Scans /Volumes/*
├── usb_linux.go     # Scans /media/$USER/*, /run/media/$USER/*, /mnt/*
├── usb_windows.go   # Scans drive letters D:\ .. Z:\
├── disk_unix.go     # syscall.Statfs for FreeBytes / TotalBytes (darwin, linux)
├── disk_windows.go  # GetDiskFreeSpaceExW for FreeBytes / TotalBytes
└── convert.go       # Wrapper around ebook-convert (Calibre) and kcc-c2e (KCC)
```

Detection heuristic (`isKindleRoot(path)`):
1. `<path>/documents` exists and is a directory.
2. `<path>/system/version.txt` exists (strong signal), **or** volume name matches `Kindle` (case-insensitive) when `system/` is hidden/restricted.
3. Also validate a user-configured `customMount` (any writable directory with `documents/` or chosen via existing `FolderPicker`).

Converter wrapper (`convert.go`):
- **Calibre (`ebook-convert`):**
  - Search `PATH` first, then known defaults:
    - macOS: `/Applications/calibre.app/Contents/MacOS/ebook-convert`
    - Windows: `C:\Program Files\Calibre2\ebook-convert.exe`, `C:\Program Files (x86)\Calibre2\ebook-convert.exe`
    - Linux: `/usr/bin/ebook-convert`, `/usr/local/bin/ebook-convert`
  - Command: `ebook-convert <input.epub> <output.{azw3|mobi}>`
- **KCC (`kcc-c2e`):**
  - Search `PATH` and standard install paths.
  - Command: `kcc-c2e -f <MOBI|EPUB> -o <outDir> <input.epub>`
- Always execute with `exec.CommandContext(ctx, ...)` and capture bounded stderr on failure.

### 3.3 `usecase` (`internal/usecase/kindle_usb.go` & `settings.go`)
- Add SQLite `kv` key in `usecase/settings.go`:
  - `kindle_usb_config` (JSON of `domain.KindleUSBConfig`)
- Default config:
  - `Mode: "convert"`, `Converter: "calibre"`, `OutputFormat: "azw3"`, `FolderLayout: "author_work"`, `Overwrite: false`.
- `KindleUSB` use case methods:
  - `Devices(ctx context.Context) ([]domain.KindleDevice, error)` (includes `customMount` if valid)
  - `Converters(ctx context.Context) []domain.KindleConverterInfo`
  - `Transfer(ctx context.Context, req domain.KindleUSBTransferRequest) ([]domain.KindleUSBItemResult, error)`
    1. Resolve target device (`req.MountPath` → first detected device → `customMount`).
    2. Validate each `filePath` is an existing `.epub` inside `DownloadRoot`.
    3. Compute destination path under `<MountPath>/documents/`:
       - `author_work`: preserve `<Author>/<Work>/` relative structure from `DownloadRoot`.
       - `flat`: `<MountPath>/documents/<filename>`.
    4. If `Mode == "convert"`:
       - Verify selected converter is available (`ErrKindleConverterMissing` otherwise).
       - Convert into a local temp directory (`os.MkdirTemp`), check free space on Kindle, copy to destination, remove temp directory.
    5. If `Mode == "raw_epub"`:
       - Check free space on Kindle, copy `.epub` directly to destination.
    6. Honor `ctx` cancellation between files and clean up temp files on error.

---

## 4. HTTP API (`internal/infra/httpapi`)

| Method | Path | Request / Response | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/kindle/usb/devices` | → `{devices: KindleDevice[], converters: KindleConverterInfo[]}` | List detected Kindles and local converters |
| `GET` | `/api/kindle/usb/config` | → `domain.KindleUSBConfig` | Read persisted USB preferences |
| `PUT` | `/api/kindle/usb/config` | `domain.KindleUSBConfig` → `domain.KindleUSBConfig` | Save USB preferences |
| `POST` | `/api/kindle/send/usb` | `domain.KindleUSBTransferRequest` → `{results: KindleUSBItemResult[]}` | Convert (if enabled) and copy files to Kindle |

### Security & Safety Checks
- Validate `filePath` is inside `DownloadRoot` (`filepath.EvalSymlinks` + prefix check).
- Sanitize destination directory segments and reject `..` traversal.
- Never allow writing directly inside `<MountPath>/system/`.
- Require `MountPath` to match either a detected device or the explicitly saved `customMount`.

---

## 5. Frontend Changes

### 5.1 API Client (`src/api/client.ts`)
Add matching TypeScript interfaces and helpers:
- `getKindleUSBDevices()`, `getKindleUSBConfig()`, `saveKindleUSBConfig(cfg)`
- `sendKindleUSB(req)`

### 5.2 USB Panel / Modal
Displayed when clicking **`Enviar via USB`** (or inside the unified **Enviar p/ Kindle** modal as a tab alongside **E-mail / Remoto**):
- Live status badge:
  - **`Kindle conectado`** (green, showing mount name + free space, e.g. `6,4 GB livres`)
  - **`Nenhum Kindle detectado`** (with **`Atualizar`** button and **`Escolher pasta manualmente`** fallback using existing `/api/dialog/folder` or picker)
- Mode selector (pt-BR):
  - **`Converter p/ Kindle nativo (AZW3/MOBI)`** — shows detected badge for **Calibre** / **KCC**, with short install hint if missing.
  - **`Copiar EPUB direto (KOReader)`** — clear warning note: *"Kindle padrão não abre EPUB via cabo; use esta opção apenas com KOReader."*
- Organization toggle: **`Autor / Obra`** vs **`Pasta raiz (documents/)`**.
- Checkbox: **`Substituir se já existir`**.
- Helpful MTP note for newer Kindles: *"Modelos novos (2024+) usam MTP e podem não aparecer como pendrive no macOS."*

### 5.3 Action Buttons
- **`/pasta` (Biblioteca):** unified **`Enviar p/ Kindle`** button (with **Remoto (E-mail)** and **USB** tabs).
- **`/downloads`:** same action on completed volume/issue cards.

---

## 6. Testing Strategy

Follow [`docs/testing.md`](../testing.md) — fast, hermetic, no real USB drive required:
- **`infra/kindle/usb_test.go`:** simulate mount trees in `t.TempDir()` (with and without `documents/` and `system/version.txt`), verify detection filtering and path sanitization.
- **`infra/kindle/convert_test.go`:** use a fake shell script binary in `t.TempDir()` as mock `ebook-convert` to verify argument passing, output discovery, stderr capture, and `ctx` cancellation.
- **`usecase/kindle_usb_test.go`:** mock detector + converter, verify `raw_epub` copy, `convert` + copy + temp cleanup, `skipped_exists` vs `overwrite`, insufficient space error, and path traversal rejection.
- Run `go test -race ./internal/...` and `make check`.

---

## 7. Rollout Checklist

- [ ] Add `domain` types and sentinel errors.
- [ ] Extend `usecase.Settings` with `kindle_usb_config`.
- [ ] Implement `infra/kindle/usb*.go`, `disk_*.go`, and `convert.go` + unit tests.
- [ ] Implement `usecase/kindle_usb.go` + unit tests.
- [ ] Wire dependencies in `cmd/server/main.go` and routes in `infra/httpapi/server.go`.
- [ ] Add frontend API helpers, unified **Enviar p/ Kindle** modal (`Remoto` / `USB` tabs), and buttons in `/pasta` and `/downloads`.
