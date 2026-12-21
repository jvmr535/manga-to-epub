package config

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// Config holds all runtime settings, overridable via environment variables.
type Config struct {
	Addr             string // HTTP listen address
	DownloadDir      string // raiz onde os mangás são salvos
	BrowserBin       string // caminho do Chromium (vazio = rod baixa o seu)
	Headless         bool
	UserAgent        string        // UA que casa com o cookie cf_clearance
	MaxWorkers       int           // downloads de capítulos em paralelo
	DataDir          string        // onde fica o banco do histórico (SQLite)
	ChapterDelay     time.Duration // espera base entre capítulos (throttle anti rate-limit)
	HistoryRetention time.Duration // poda jobs finalizados mais velhos no boot (0 = nunca)
	ComickzToken     string        // token opcional do ComickZ (MM_COMICKZ_TOKEN)
}

const defaultUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
	"AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36"

// Load builds a Config from defaults + environment overrides.
func Load() Config {
	home, _ := os.UserHomeDir()
	c := Config{
		Addr:             env("MM_ADDR", ":8080"),
		DownloadDir:      env("MM_DOWNLOAD_DIR", filepath.Join(home, "Downloads")),
		BrowserBin:       env("MM_BROWSER_BIN", defaultBrowserBin(home)),
		Headless:         env("MM_HEADLESS", "true") != "false",
		UserAgent:        env("MM_USER_AGENT", detectDefaultUA()),
		MaxWorkers:       2,
		DataDir:          env("MM_DATA_DIR", filepath.Join(home, ".meumanga")),
		ChapterDelay:     time.Duration(envInt("MM_CHAPTER_DELAY_MS", 0)) * time.Millisecond,
		HistoryRetention: time.Duration(envInt("MM_HISTORY_RETENTION_DAYS", 30)) * 24 * time.Hour,
		ComickzToken:     strings.TrimSpace(os.Getenv("MM_COMICKZ_TOKEN")),
	}
	return c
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

// detectDefaultUA detects the installed Chromium major version on macOS so the
// User-Agent matches the browser that minted the cf_clearance cookie (Cloudflare
// binds cf_clearance to the exact Chrome major version).
func detectDefaultUA() string {
	if runtime.GOOS == "darwin" {
		plists := []string{
			"/Applications/Google Chrome.app/Contents/Info.plist",
			"/Applications/Dia.app/Contents/Info.plist",
			"/Applications/Brave Browser.app/Contents/Info.plist",
			"/Applications/Microsoft Edge.app/Contents/Info.plist",
			"/Applications/Vivaldi.app/Contents/Info.plist",
			"/Applications/Arc.app/Contents/Info.plist",
			"/Applications/Chromium.app/Contents/Info.plist",
		}
		for _, p := range plists {
			if _, err := os.Stat(p); err != nil {
				continue
			}
			out, err := exec.Command("defaults", "read", p, "CFBundleShortVersionString").Output()
			if err != nil {
				continue
			}
			ver := strings.TrimSpace(string(out))
			if major, _, _ := strings.Cut(ver, "."); major != "" {
				if _, err := strconv.Atoi(major); err == nil {
					return fmt.Sprintf(
						"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/%s.0.0.0 Safari/537.36",
						major,
					)
				}
			}
		}
	}
	return defaultUA
}

// defaultBrowserBin prefere o Chromium do Playwright se existir, ou o Google Chrome
// instalado no sistema (para casar a versão real com o cookie cf_clearance).
func defaultBrowserBin(home string) string {
	candidates := []string{
		filepath.Join(home, "Library", "Caches", "ms-playwright",
			"chromium-1228", "chrome-mac-arm64",
			"Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
		"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		"/Applications/Chromium.app/Contents/MacOS/Chromium",
	}
	for _, p := range candidates {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
