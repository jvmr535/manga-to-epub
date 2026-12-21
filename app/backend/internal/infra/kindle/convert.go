package kindle

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"manga-to-epub/internal/domain"
)

// LocalConverter wraps optional external CLI tools (Calibre ebook-convert and KCC kcc-c2e).
type LocalConverter struct {
	// Optional overrides for testing.
	calibrePath string
	kccPath     string
}

// NewLocalConverter returns a converter using PATH and known default install locations.
func NewLocalConverter() *LocalConverter {
	return &LocalConverter{}
}

// List reports availability of supported local converters.
func (c *LocalConverter) List(_ context.Context) []domain.KindleConverterInfo {
	calPath := c.findCalibre()
	kccPath := c.findKCC()
	return []domain.KindleConverterInfo{
		{
			ID:        "calibre",
			Name:      "Calibre (ebook-convert)",
			Path:      calPath,
			Available: calPath != "",
		},
		{
			ID:        "kcc",
			Name:      "Kindle Comic Converter (kcc-c2e)",
			Path:      kccPath,
			Available: kccPath != "",
		},
	}
}

// Convert converts inputEPUB into outputFormat inside outDir and returns the generated file path.
func (c *LocalConverter) Convert(ctx context.Context, converterID, inputEPUB, outputFormat, outDir string) (string, error) {
	if converterID == "" {
		converterID = "calibre"
	}
	outputFormat = strings.ToLower(strings.TrimPrefix(outputFormat, "."))
	if outputFormat != "azw3" && outputFormat != "mobi" && outputFormat != "epub" {
		outputFormat = "azw3"
	}
	baseName := strings.TrimSuffix(filepath.Base(inputEPUB), filepath.Ext(inputEPUB))

	switch converterID {
	case "calibre":
		bin := c.findCalibre()
		if bin == "" {
			return "", domain.ErrKindleConverterMissing
		}
		outPath := filepath.Join(outDir, baseName+"."+outputFormat)
		args := []string{
			inputEPUB,
			outPath,
			"--output-profile", "kindle_pw3",
			"--preserve-cover-aspect-ratio",
		}
		if outputFormat == "epub" {
			args = append(args, "--no-default-epub-cover")
		}
		cmd := exec.CommandContext(ctx, bin, args...)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		if err := cmd.Run(); err != nil {
			msg := strings.TrimSpace(stderr.String())
			if len(msg) > 400 {
				msg = msg[:400]
			}
			if msg != "" {
				return "", fmt.Errorf("calibre ebook-convert: %s (%w)", msg, err)
			}
			return "", fmt.Errorf("calibre ebook-convert: %w", err)
		}
		if _, err := os.Stat(outPath); err != nil {
			return "", fmt.Errorf("calibre output missing: %w", err)
		}
		return outPath, nil

	case "kcc":
		bin := c.findKCC()
		if bin == "" {
			return "", domain.ErrKindleConverterMissing
		}
		kccFmt := "MOBI"
		if outputFormat == "epub" {
			kccFmt = "EPUB"
		}
		cmd := exec.CommandContext(ctx, bin, "-p", "KPW3", "-m", "-f", kccFmt, "-o", outDir, inputEPUB)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		if err := cmd.Run(); err != nil {
			msg := strings.TrimSpace(stderr.String())
			if len(msg) > 400 {
				msg = msg[:400]
			}
			if msg != "" {
				return "", fmt.Errorf("kcc-c2e: %s (%w)", msg, err)
			}
			return "", fmt.Errorf("kcc-c2e: %w", err)
		}
		// Find the newly generated file inside outDir.
		entries, err := os.ReadDir(outDir)
		if err != nil {
			return "", fmt.Errorf("read kcc output dir: %w", err)
		}
		for _, e := range entries {
			if e.IsDir() {
				continue
			}
			ext := strings.ToLower(filepath.Ext(e.Name()))
			if ext == ".mobi" || ext == ".azw3" || ext == ".epub" {
				return filepath.Join(outDir, e.Name()), nil
			}
		}
		return "", fmt.Errorf("kcc-c2e: nenhum arquivo gerado em %s", outDir)

	default:
		return "", domain.ErrKindleConverterMissing
	}
}

func (c *LocalConverter) findCalibre() string {
	if c.calibrePath != "" {
		return c.calibrePath
	}
	if p, err := exec.LookPath("ebook-convert"); err == nil {
		return p
	}
	candidates := []string{
		"/Applications/calibre.app/Contents/MacOS/ebook-convert",
		"/usr/bin/ebook-convert",
		"/usr/local/bin/ebook-convert",
		`C:\Program Files\Calibre2\ebook-convert.exe`,
		`C:\Program Files (x86)\Calibre2\ebook-convert.exe`,
	}
	for _, p := range candidates {
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}

func (c *LocalConverter) findKCC() string {
	if c.kccPath != "" {
		return c.kccPath
	}
	for _, name := range []string{"kcc-c2e", "kcc-c2e.exe"} {
		if p, err := exec.LookPath(name); err == nil {
			return p
		}
	}
	candidates := []string{
		"/Applications/Kindle Comic Converter.app/Contents/MacOS/kcc-c2e",
		"/usr/local/bin/kcc-c2e",
		"/usr/bin/kcc-c2e",
	}
	for _, p := range candidates {
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}
