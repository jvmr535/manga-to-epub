package usecase

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"manga-to-epub/internal/domain"
	"manga-to-epub/internal/infra/kindle"
)

// KindleRemote manages remote email delivery to @kindle.com addresses.
type KindleRemote struct {
	settings  *Settings
	sender    domain.KindleEmailSender
	optimizer func(srcPath string, targetBytes int64) (string, error)
}

// NewKindleRemote wires a KindleRemote use case.
func NewKindleRemote(settings *Settings, sender domain.KindleEmailSender) *KindleRemote {
	return &KindleRemote{
		settings:  settings,
		sender:    sender,
		optimizer: kindle.OptimizeEPUBToTarget,
	}
}

// Status returns the current SMTP config without exposing the password.
func (u *KindleRemote) Status() domain.KindleSMTPStatus {
	cfg := u.settings.KindleSMTPConfig()
	return domain.KindleSMTPStatus{
		KindleSMTPConfig:   cfg,
		PasswordConfigured: strings.TrimSpace(u.settings.KindleSMTPPassword()) != "",
	}
}

// SaveConfig persists SMTP settings and optionally updates/clears the password.
func (u *KindleRemote) SaveConfig(cfg domain.KindleSMTPConfig, password string, clearPassword bool) (domain.KindleSMTPStatus, error) {
	cfg = cfg.Normalized()
	if !cfg.Valid() {
		return domain.KindleSMTPStatus{}, fmt.Errorf("configuração SMTP inválida")
	}
	if err := u.settings.SetKindleSMTPConfig(cfg); err != nil {
		return domain.KindleSMTPStatus{}, fmt.Errorf("save kindle smtp config: %w", err)
	}
	if clearPassword {
		if err := u.settings.SetKindleSMTPPassword(""); err != nil {
			return domain.KindleSMTPStatus{}, fmt.Errorf("clear kindle smtp password: %w", err)
		}
	} else if strings.TrimSpace(password) != "" {
		if err := u.settings.SetKindleSMTPPassword(password); err != nil {
			return domain.KindleSMTPStatus{}, fmt.Errorf("save kindle smtp password: %w", err)
		}
	}
	return u.Status(), nil
}

// TestConnection verifies the saved SMTP handshake and credentials.
func (u *KindleRemote) TestConnection(ctx context.Context) error {
	cfg := u.settings.KindleSMTPConfig().Normalized()
	pw := u.settings.KindleSMTPPassword()
	if strings.TrimSpace(cfg.KindleEmail) == "" || strings.TrimSpace(cfg.FromEmail) == "" || strings.TrimSpace(cfg.SMTPHost) == "" {
		return domain.ErrKindleNotConfigured
	}
	return u.sender.Test(ctx, cfg, pw)
}

// TestWithConfig verifies the SMTP handshake using the provided config (falling back
// to the saved password when password is empty).
func (u *KindleRemote) TestWithConfig(ctx context.Context, cfg domain.KindleSMTPConfig, password string) error {
	cfg = cfg.Normalized()
	if strings.TrimSpace(cfg.KindleEmail) == "" || strings.TrimSpace(cfg.FromEmail) == "" || strings.TrimSpace(cfg.SMTPHost) == "" {
		return domain.ErrKindleNotConfigured
	}
	if strings.TrimSpace(password) == "" {
		password = u.settings.KindleSMTPPassword()
	}
	return u.sender.Test(ctx, cfg, password)
}

// SendFiles sends one or more EPUB files under DownloadRoot via SMTP.
func (u *KindleRemote) SendFiles(ctx context.Context, req domain.KindleSendRequest) ([]domain.KindleSendItemResult, error) {
	cfg := u.settings.KindleSMTPConfig().Normalized()
	pw := u.settings.KindleSMTPPassword()
	if strings.TrimSpace(cfg.KindleEmail) == "" || strings.TrimSpace(cfg.FromEmail) == "" || strings.TrimSpace(cfg.SMTPHost) == "" {
		return nil, domain.ErrKindleNotConfigured
	}
	if len(req.FilePaths) == 0 {
		return nil, fmt.Errorf("nenhum arquivo selecionado para envio")
	}

	root := u.settings.DownloadDir()
	maxBytes := int64(cfg.MaxFileMB) * 1024 * 1024
	results := make([]domain.KindleSendItemResult, 0, len(req.FilePaths))

	for _, rawPath := range req.FilePaths {
		select {
		case <-ctx.Done():
			return results, ctx.Err()
		default:
		}
		item := domain.KindleSendItemResult{
			FilePath: rawPath,
			FileName: filepath.Base(rawPath),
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
			item.Error = "apenas arquivos .epub são suportados para envio remoto"
			results = append(results, item)
			continue
		}
		info, err := os.Stat(safePath)
		if err != nil || info.IsDir() {
			item.Status = "failed"
			item.Error = "arquivo não encontrado no disco"
			results = append(results, item)
			continue
		}
		item.SizeBytes = info.Size()
		targetPath := safePath
		sentBytes := info.Size()

		if sentBytes > maxBytes {
			if req.Optimize && u.optimizer != nil {
				// Leave 256 KB safety headroom below the hard cap.
				target := maxBytes - 256*1024
				if target <= 0 {
					target = maxBytes
				}
				optPath, optErr := u.optimizer(safePath, target)
				if optErr != nil {
					item.Status = "failed"
					item.Error = fmt.Sprintf("falha ao otimizar EPUB: %v", optErr)
					results = append(results, item)
					continue
				}
				defer func(p string) { _ = os.Remove(p) }(optPath)
				optInfo, statErr := os.Stat(optPath)
				if statErr == nil {
					targetPath = optPath
					sentBytes = optInfo.Size()
					item.Optimized = true
				}
			}
			if sentBytes > maxBytes {
				item.Status = "skipped_too_large"
				item.SentBytes = sentBytes
				item.Error = fmt.Sprintf("%s (%.1f MB > limite de %d MB)", domain.ErrKindleFileTooLarge.Error(), float64(sentBytes)/(1024*1024), cfg.MaxFileMB)
				results = append(results, item)
				continue
			}
		}

		if err := u.sender.Send(ctx, cfg, pw, targetPath, item.FileName); err != nil {
			item.Status = "failed"
			item.Error = err.Error()
			results = append(results, item)
			continue
		}
		item.SentBytes = sentBytes
		item.Status = "sent"
		results = append(results, item)
	}
	return results, nil
}

// ListWorkEPUBs discovers EPUB files for a library work inside DownloadRoot.
func ListWorkEPUBs(downloadRoot, author, workName string) ([]domain.KindleFileItem, error) {
	if strings.TrimSpace(author) == "" || strings.TrimSpace(workName) == "" {
		return nil, domain.ErrKindleInvalidPath
	}
	workDir := filepath.Join(downloadRoot, author, workName)
	safeDir, err := resolveInsideRoot(downloadRoot, workDir)
	if err != nil {
		return nil, err
	}

	var items []domain.KindleFileItem
	for _, sub := range []struct {
		dir  string
		kind string
	}{
		{dir: "Volumes", kind: "volume"},
		{dir: "Issues", kind: "issue"},
	} {
		dirPath := filepath.Join(safeDir, sub.dir)
		entries, err := os.ReadDir(dirPath)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if e.IsDir() || strings.ToLower(filepath.Ext(e.Name())) != ".epub" {
				continue
			}
			info, err := e.Info()
			if err != nil {
				continue
			}
			items = append(items, domain.KindleFileItem{
				Path:      filepath.Join(dirPath, e.Name()),
				Name:      e.Name(),
				Kind:      sub.kind,
				SizeBytes: info.Size(),
			})
		}
	}

	sort.Slice(items, func(i, j int) bool {
		if items[i].Kind != items[j].Kind {
			return items[i].Kind == "volume"
		}
		return items[i].Name < items[j].Name
	})
	return items, nil
}

// ResolveSafePath verifies that rawPath resolves inside DownloadRoot.
func ResolveSafePath(downloadRoot, rawPath string) (string, error) {
	return resolveInsideRoot(downloadRoot, rawPath)
}

// resolveInsideRoot checks that target is located within root after resolving symlinks.
func resolveInsideRoot(root, target string) (string, error) {
	if strings.TrimSpace(root) == "" || strings.TrimSpace(target) == "" {
		return "", domain.ErrKindleInvalidPath
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", domain.ErrKindleInvalidPath
	}
	if realRoot, err := filepath.EvalSymlinks(absRoot); err == nil {
		absRoot = realRoot
	}
	absTarget, err := filepath.Abs(target)
	if err != nil {
		return "", domain.ErrKindleInvalidPath
	}
	if realTarget, err := filepath.EvalSymlinks(absTarget); err == nil {
		absTarget = realTarget
	}
	rel, err := filepath.Rel(absRoot, absTarget)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", domain.ErrKindleInvalidPath
	}
	return absTarget, nil
}
