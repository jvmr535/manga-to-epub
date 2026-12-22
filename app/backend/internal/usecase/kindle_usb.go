package usecase

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"manga-to-epub/internal/domain"
	"manga-to-epub/internal/infra/kindle"
)

// KindleUSB manages USB device detection, optional conversion, and safe file copy.
type KindleUSB struct {
	settings  *Settings
	detector  domain.KindleDeviceDetector
	converter domain.KindleConverter
}

// NewKindleUSB wires a KindleUSB use case.
func NewKindleUSB(settings *Settings, detector domain.KindleDeviceDetector, converter domain.KindleConverter) *KindleUSB {
	return &KindleUSB{
		settings:  settings,
		detector:  detector,
		converter: converter,
	}
}

// Config returns persisted USB transfer preferences.
func (u *KindleUSB) Config() domain.KindleUSBConfig {
	return u.settings.KindleUSBConfig()
}

// SaveConfig persists USB transfer preferences.
func (u *KindleUSB) SaveConfig(cfg domain.KindleUSBConfig) (domain.KindleUSBConfig, error) {
	cfg = cfg.Normalized()
	if !cfg.Valid() {
		return domain.KindleUSBConfig{}, fmt.Errorf("configuração USB inválida")
	}
	if err := u.settings.SetKindleUSBConfig(cfg); err != nil {
		return domain.KindleUSBConfig{}, fmt.Errorf("save kindle usb config: %w", err)
	}
	return u.Config(), nil
}

// Devices returns detected Mass Storage Kindles plus the saved customMount if valid.
func (u *KindleUSB) Devices(ctx context.Context) ([]domain.KindleDevice, error) {
	devices, err := u.detector.Detect(ctx)
	if err != nil {
		return nil, err
	}
	cfg := u.settings.KindleUSBConfig()
	if strings.TrimSpace(cfg.CustomMount) != "" {
		if manual, ok := kindle.InspectManualPath(cfg.CustomMount); ok {
			exists := false
			for _, d := range devices {
				if filepath.Clean(d.MountPath) == filepath.Clean(manual.MountPath) {
					exists = true
					break
				}
			}
			if !exists {
				devices = append(devices, manual)
			}
		}
	}
	return devices, nil
}

// Converters reports available local CLI converters (Calibre / KCC).
func (u *KindleUSB) Converters(ctx context.Context) []domain.KindleConverterInfo {
	return u.converter.List(ctx)
}

// Transfer converts (if configured) and copies EPUB files to the target Kindle.
func (u *KindleUSB) Transfer(ctx context.Context, req domain.KindleUSBTransferRequest) ([]domain.KindleUSBItemResult, error) {
	if len(req.FilePaths) == 0 {
		return nil, fmt.Errorf("nenhum arquivo selecionado para transferência")
	}
	devices, err := u.Devices(ctx)
	if err != nil {
		return nil, err
	}

	var target domain.KindleDevice
	found := false
	reqMount := strings.TrimSpace(req.MountPath)
	if reqMount != "" {
		cleanReq := filepath.Clean(reqMount)
		for _, d := range devices {
			if filepath.Clean(d.MountPath) == cleanReq {
				target = d
				found = true
				break
			}
		}
	} else if len(devices) > 0 {
		target = devices[0]
		found = true
	}
	if !found {
		return nil, domain.ErrKindleNotConnected
	}

	cfg := u.settings.KindleUSBConfig().Normalized()
	mode := cfg.Mode
	if req.Mode == "convert" || req.Mode == "raw_epub" {
		mode = req.Mode
	}
	overwrite := cfg.Overwrite
	if req.Overwrite != nil {
		overwrite = *req.Overwrite
	}

	if mode == "convert" {
		hasConverter := false
		for _, info := range u.converter.List(ctx) {
			if info.ID == cfg.Converter && info.Available {
				hasConverter = true
				break
			}
		}
		if !hasConverter {
			return nil, domain.ErrKindleConverterMissing
		}
	}

	root := u.settings.DownloadDir()
	results := make([]domain.KindleUSBItemResult, 0, len(req.FilePaths))

	for _, rawPath := range req.FilePaths {
		select {
		case <-ctx.Done():
			return results, ctx.Err()
		default:
		}

		item := domain.KindleUSBItemResult{
			SourcePath: rawPath,
			FileName:   filepath.Base(rawPath),
		}

		safePath, err := resolveInsideRoot(root, rawPath)
		if err != nil {
			item.Status = "failed"
			item.Error = err.Error()
			results = append(results, item)
			continue
		}
		if strings.ToLower(filepath.Ext(safePath)) != ".epub" {
			item.Status = "failed"
			item.Error = "apenas arquivos .epub são suportados como origem"
			results = append(results, item)
			continue
		}
		if _, err := os.Stat(safePath); err != nil {
			item.Status = "failed"
			item.Error = "arquivo não encontrado no disco"
			results = append(results, item)
			continue
		}

		fileToCopy := safePath
		outFormat := "epub"
		var tempDir string
		if mode == "convert" {
			tempDir, err = os.MkdirTemp("", "hanko-kindle-usb-*")
			if err != nil {
				item.Status = "failed"
				item.Error = fmt.Sprintf("erro ao criar pasta temporária: %v", err)
				results = append(results, item)
				continue
			}
			outFormat = cfg.OutputFormat
			if outFormat == "epub" {
				outFormat = "azw3"
			}
			convertedPath, convErr := u.converter.Convert(ctx, cfg.Converter, safePath, outFormat, tempDir)
			if convErr != nil {
				_ = os.RemoveAll(tempDir)
				item.Status = "failed"
				item.Error = convErr.Error()
				results = append(results, item)
				continue
			}
			fileToCopy = convertedPath
			item.FileName = filepath.Base(convertedPath)
			outFormat = strings.TrimPrefix(strings.ToLower(filepath.Ext(convertedPath)), ".")
		}

		srcInfo, err := os.Stat(fileToCopy)
		if err != nil {
			if tempDir != "" {
				_ = os.RemoveAll(tempDir)
			}
			item.Status = "failed"
			item.Error = err.Error()
			results = append(results, item)
			continue
		}
		item.SizeBytes = srcInfo.Size()
		item.Format = outFormat

		// Ensure we never write inside system/
		relDestDir := "documents"
		destDir := target.DocsPath
		if cfg.FolderLayout == "author_work" {
			if rel, relErr := filepath.Rel(root, safePath); relErr == nil {
				parts := strings.Split(rel, string(filepath.Separator))
				if len(parts) >= 3 {
					authorSeg := sanitizeSegment(parts[0])
					workSeg := sanitizeSegment(parts[1])
					relDestDir = "documents/" + authorSeg + "/" + workSeg
					destDir = filepath.Join(target.DocsPath, authorSeg, workSeg)
				}
			}
		}

		if target.Transport == "mtp" {
			mtpDest, skipped, mtpErr := kindle.TransferMTP(ctx, fileToCopy, relDestDir, item.FileName, overwrite)
			if tempDir != "" {
				_ = os.RemoveAll(tempDir)
			}
			if mtpErr != nil {
				item.Status = "failed"
				item.Error = mtpErr.Error()
				results = append(results, item)
				continue
			}
			item.DestPath = mtpDest
			if skipped {
				item.Status = "skipped_exists"
			} else if mode == "convert" {
				item.Status = "converted_and_copied"
			} else {
				item.Status = "copied"
			}
			results = append(results, item)
			continue
		}

		destPath := filepath.Join(destDir, item.FileName)
		if strings.Contains(strings.ToLower(filepath.ToSlash(destPath)), "/system/") {
			if tempDir != "" {
				_ = os.RemoveAll(tempDir)
			}
			item.Status = "failed"
			item.Error = "destino inválido (pasta system/ do Kindle é protegida)"
			results = append(results, item)
			continue
		}

		if !overwrite {
			if _, statErr := os.Stat(destPath); statErr == nil {
				if tempDir != "" {
					_ = os.RemoveAll(tempDir)
				}
				item.DestPath = destPath
				item.Status = "skipped_exists"
				results = append(results, item)
				continue
			}
		}

		if target.FreeBytes > 0 && uint64(srcInfo.Size()) > target.FreeBytes {
			if tempDir != "" {
				_ = os.RemoveAll(tempDir)
			}
			item.Status = "failed"
			item.Error = domain.ErrKindleNoSpace.Error()
			results = append(results, item)
			continue
		}

		if err := copyFileAtomic(fileToCopy, destPath); err != nil {
			if tempDir != "" {
				_ = os.RemoveAll(tempDir)
			}
			item.Status = "failed"
			item.Error = err.Error()
			results = append(results, item)
			continue
		}
		if tempDir != "" {
			_ = os.RemoveAll(tempDir)
		}

		item.DestPath = destPath
		if mode == "convert" {
			item.Status = "converted_and_copied"
		} else {
			item.Status = "copied"
		}
		results = append(results, item)
	}

	return results, nil
}

func sanitizeSegment(s string) string {
	s = strings.ReplaceAll(s, "..", "")
	s = strings.ReplaceAll(s, "/", "_")
	s = strings.ReplaceAll(s, "\\", "_")
	return strings.TrimSpace(s)
}

func copyFileAtomic(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return fmt.Errorf("create kindle destination dir: %w", err)
	}
	in, err := os.Open(src)
	if err != nil {
		return fmt.Errorf("open source: %w", err)
	}
	defer in.Close()

	tmp := dst + ".tmp"
	out, err := os.Create(tmp)
	if err != nil {
		return fmt.Errorf("create temp file on kindle: %w", err)
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(tmp)
		return fmt.Errorf("copy to kindle: %w", err)
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("flush kindle file: %w", err)
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("finalize kindle file: %w", err)
	}
	return nil
}
