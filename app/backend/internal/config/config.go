package config

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Config holds all runtime settings, overridable via environment variables.
type Config struct {
	Addr             string        // HTTP listen address
	DownloadDir      string        // raiz onde os mangás são salvos
	DataDir          string        // onde fica o banco do histórico (SQLite)
	ChapterDelay     time.Duration // espera base entre capítulos no modo sequencial
	HistoryRetention time.Duration // poda jobs finalizados mais velhos no boot (0 = nunca)
	ComickzToken     string        // token opcional do ComickZ (MM_COMICKZ_TOKEN)
}

// Load builds a Config from defaults + environment overrides.
func Load() Config {
	home, _ := os.UserHomeDir()
	return Config{
		Addr:             env("MM_ADDR", ":8080"),
		DownloadDir:      env("MM_DOWNLOAD_DIR", filepath.Join(home, "Downloads")),
		DataDir:          env("MM_DATA_DIR", filepath.Join(home, ".manga-to-epub")),
		ChapterDelay:     time.Duration(envInt("MM_CHAPTER_DELAY_MS", 0)) * time.Millisecond,
		HistoryRetention: time.Duration(envInt("MM_HISTORY_RETENTION_DAYS", 30)) * 24 * time.Hour,
		ComickzToken:     strings.TrimSpace(os.Getenv("MM_COMICKZ_TOKEN")),
	}
}

// envInt lê um inteiro de uma variável de ambiente, com fallback.
func envInt(key string, def int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
